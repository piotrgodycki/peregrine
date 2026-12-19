import { compareVersions } from '@peregrine/inventory';
import {
  type Advisory,
  type AdvisorySeverity,
  fixedVersions,
  type OsvClient,
  osvEcosystem,
  type VulnerabilityRef,
} from '@peregrine/vulnerabilities';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Executor } from './database.js';
import { event, insertEvents } from './inventory.js';
import {
  advisories,
  findings,
  inventoryComponents,
  projects,
  servers,
  vulnerabilityChecks,
} from './schema.js';

/*
 * Matches the inventory against OSV. Each package version is asked about at most once
 * per cache period, whichever servers run it; findings are then reconciled per server.
 */

const SUPPORTED_ECOSYSTEMS = ['npm', 'maven', 'composer'];
const SEVERITY_RANK: Record<AdvisorySeverity, number> = {
  critical: 4,
  high: 3,
  // An advisory without a rating is treated like a medium one when filtering.
  unknown: 2,
  medium: 2,
  low: 1,
};
// Any constant works; it only has to be the same in every instance.
const SCAN_LOCK = 7_364_201;

export interface ScanOptions {
  now?: Date;
  /** How long a package version's OSV answer is reused. */
  cacheTtlSeconds: number;
}

export interface ScanSummary {
  /** Package versions asked about in this scan. */
  checked: number;
  /** Package versions answered from the cache. */
  cached: number;
  advisoriesFetched: number;
  /** Advisories OSV could not return; tried again on the next scan. */
  advisoryErrors: number;
  found: number;
  resolved: number;
}

interface InventoryItem {
  projectId: string;
  serverId: string;
  ecosystem: string;
  name: string;
  location: string;
  version: string;
  purl: string;
}

type FindingKey = string;

export async function scanVulnerabilities(
  db: Executor,
  osv: OsvClient,
  { now = new Date(), cacheTtlSeconds }: ScanOptions,
): Promise<ScanSummary> {
  const items = await scannableInventory(db);
  const packages = uniqueBy(items, (item) => item.purl);

  const checks = await loadChecks(
    db,
    packages.map((p) => p.purl),
  );
  const expiry = now.getTime() - cacheTtlSeconds * 1000;
  const stale = packages.filter((p) => (checks.get(p.purl)?.checkedAt.getTime() ?? 0) <= expiry);

  const refs = await osv.queryBatch(
    stale.map((p) => ({
      ecosystem: osvEcosystem(p.ecosystem) ?? p.ecosystem,
      name: p.name,
      version: p.version,
    })),
  );
  const latestModified = new Map<string, string>();
  for (const [index, pkg] of stale.entries()) {
    const found: VulnerabilityRef[] = refs[index] ?? [];
    for (const ref of found) latestModified.set(ref.id, ref.modified);
    checks.set(pkg.purl, { checkedAt: now, advisoryIds: found.map((r) => r.id) });
    await db
      .insert(vulnerabilityChecks)
      .values({ purl: pkg.purl, checkedAt: now, advisoryIds: found.map((r) => r.id) })
      .onConflictDoUpdate({
        target: vulnerabilityChecks.purl,
        set: { checkedAt: now, advisoryIds: found.map((r) => r.id) },
      });
  }

  const { fetched, errors } = await refreshAdvisories(db, osv, checks, latestModified, now);
  const { found, resolved } = await reconcileFindings(db, items, checks, now);

  return {
    checked: stale.length,
    cached: packages.length - stale.length,
    advisoriesFetched: fetched,
    advisoryErrors: errors,
    found,
    resolved,
  };
}

async function scannableInventory(db: Executor): Promise<InventoryItem[]> {
  return db
    .select({
      projectId: inventoryComponents.projectId,
      serverId: inventoryComponents.serverId,
      ecosystem: inventoryComponents.ecosystem,
      name: inventoryComponents.name,
      location: inventoryComponents.location,
      version: inventoryComponents.version,
      purl: inventoryComponents.purl,
    })
    .from(inventoryComponents)
    .innerJoin(
      servers,
      and(
        eq(servers.projectId, inventoryComponents.projectId),
        eq(servers.id, inventoryComponents.serverId),
      ),
    )
    .innerJoin(projects, eq(projects.id, inventoryComponents.projectId))
    .where(
      and(
        inArray(inventoryComponents.ecosystem, SUPPORTED_ECOSYSTEMS),
        isNull(servers.archivedAt),
        isNull(projects.archivedAt),
      ),
    );
}

interface Check {
  checkedAt: Date;
  advisoryIds: string[];
}

async function loadChecks(db: Executor, purls: string[]): Promise<Map<string, Check>> {
  if (purls.length === 0) return new Map();
  const rows = await db
    .select()
    .from(vulnerabilityChecks)
    .where(inArray(vulnerabilityChecks.purl, purls));
  return new Map(rows.map((r) => [r.purl, { checkedAt: r.checkedAt, advisoryIds: r.advisoryIds }]));
}

/** Fetches advisories that are new, changed since they were stored, or failed last time. */
async function refreshAdvisories(
  db: Executor,
  osv: OsvClient,
  checks: Map<string, Check>,
  latestModified: Map<string, string>,
  now: Date,
): Promise<{ fetched: number; errors: number }> {
  const ids = [...new Set([...checks.values()].flatMap((c) => c.advisoryIds))];
  if (ids.length === 0) return { fetched: 0, errors: 0 };

  const stored = new Map(
    (
      await db
        .select({ id: advisories.id, modified: advisories.modified })
        .from(advisories)
        .where(inArray(advisories.id, ids))
    ).map((a) => [a.id, a.modified]),
  );
  const outdated = ids.filter((id) => {
    const modified = stored.get(id);
    return (
      modified === undefined || (latestModified.has(id) && latestModified.get(id) !== modified)
    );
  });

  let fetched = 0;
  let errors = 0;
  for (const id of outdated) {
    let advisory: Advisory;
    try {
      advisory = await osv.getAdvisory(id);
    } catch {
      errors++;
      continue;
    }
    const values = {
      aliases: advisory.aliases,
      summary: advisory.summary,
      severity: advisory.severity,
      cvssScore: advisory.cvssScore,
      url: advisory.url,
      modified: advisory.modified,
      withdrawnAt: advisory.withdrawn ? new Date(advisory.withdrawn) : null,
      details: advisory,
      fetchedAt: now,
    };
    await db
      .insert(advisories)
      .values({ id: advisory.id, ...values })
      .onConflictDoUpdate({ target: advisories.id, set: values });
    fetched++;
  }
  return { fetched, errors };
}

/**
 * Opens findings for affected components and resolves those no longer affected, with a
 * `vulnerability.found` or `vulnerability.resolved` event each. Components whose check
 * or advisory is missing keep their findings as they are.
 */
async function reconcileFindings(
  db: Executor,
  items: InventoryItem[],
  checks: Map<string, Check>,
  now: Date,
): Promise<{ found: number; resolved: number }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SCAN_LOCK})`);

    const ids = [...new Set([...checks.values()].flatMap((c) => c.advisoryIds))];
    const known = new Map(
      ids.length === 0
        ? []
        : (await tx.select().from(advisories).where(inArray(advisories.id, ids))).map((a) => [
            a.id,
            a,
          ]),
    );

    const itemsByComponent = new Map(items.map((item) => [componentKey(item), item]));
    const desired = new Map<FindingKey, { item: InventoryItem; advisoryId: string }>();
    const undecided = new Set<string>();
    for (const item of items) {
      const check = checks.get(item.purl);
      if (!check) {
        undecided.add(componentKey(item));
        continue;
      }
      for (const advisoryId of check.advisoryIds) {
        const advisory = known.get(advisoryId);
        if (!advisory) {
          undecided.add(componentKey(item));
          continue;
        }
        if (advisory.withdrawnAt) continue;
        desired.set(findingKey(item, advisoryId), { item, advisoryId });
      }
    }

    const open = await tx.select().from(findings).where(isNull(findings.resolvedAt));
    const openByKey = new Map(open.map((f) => [findingKey(f, f.advisoryId), f]));
    const newEvents = [];

    let resolved = 0;
    for (const finding of sortFindings(open)) {
      const key = findingKey(finding, finding.advisoryId);
      const wanted = desired.get(key);
      if (wanted) {
        const fixed = fixedFor(known.get(finding.advisoryId), wanted.item);
        await tx
          .update(findings)
          .set({
            lastConfirmedAt: now,
            version: wanted.item.version,
            purl: wanted.item.purl,
            fixedVersions: fixed,
          })
          .where(eq(findings.id, finding.id));
        continue;
      }
      if (undecided.has(componentKey(finding))) continue;

      const current = itemsByComponent.get(componentKey(finding));
      const resolution = !current
        ? 'removed'
        : current.version !== finding.version
          ? 'upgraded'
          : 'no-longer-affected';
      await tx
        .update(findings)
        .set({ resolvedAt: now, resolution })
        .where(eq(findings.id, finding.id));
      newEvents.push(
        event(finding, now, null, 'vulnerability.resolved', {
          advisoryId: finding.advisoryId,
          ecosystem: finding.ecosystem,
          name: finding.name,
          version: finding.version,
          location: finding.location,
          resolution,
          ...(current && current.version !== finding.version
            ? { newVersion: current.version }
            : {}),
        }),
      );
      resolved++;
    }

    let found = 0;
    const additions = [...desired.entries()]
      .filter(([key]) => !openByKey.has(key))
      .map(([, value]) => value)
      .sort((a, b) =>
        compareFindingOrder(
          { ...a.item, advisoryId: a.advisoryId },
          { ...b.item, advisoryId: b.advisoryId },
        ),
      );
    for (const { item, advisoryId } of additions) {
      const advisory = known.get(advisoryId);
      if (!advisory) continue;
      const fixed = fixedFor(advisory, item);
      await tx.insert(findings).values({
        projectId: item.projectId,
        serverId: item.serverId,
        ecosystem: item.ecosystem,
        name: item.name,
        location: item.location,
        version: item.version,
        purl: item.purl,
        advisoryId,
        severity: advisory.severity,
        fixedVersions: fixed,
        firstFoundAt: now,
        lastConfirmedAt: now,
      });
      newEvents.push(
        event(item, now, null, 'vulnerability.found', {
          advisoryId,
          aliases: advisory.aliases,
          summary: advisory.summary,
          severity: advisory.severity,
          ecosystem: item.ecosystem,
          name: item.name,
          version: item.version,
          location: item.location,
          purl: item.purl,
          fixedVersions: fixed,
        }),
      );
      found++;
    }

    await insertEvents(tx, newEvents);
    return { found, resolved };
  });
}

export interface FindingRow {
  id: number;
  projectId: string;
  serverId: string;
  ecosystem: string;
  name: string;
  version: string;
  location: string;
  purl: string;
  advisoryId: string;
  aliases: string[];
  summary: string;
  severity: string;
  cvssScore: number | null;
  url: string;
  fixedVersions: string[];
  firstFoundAt: Date;
}

export interface FindingFilter {
  projectId?: string;
  minSeverity?: Exclude<AdvisorySeverity, 'unknown'>;
}

/** Open findings on active servers, most severe first. */
export async function listFindings(
  db: Executor,
  filter: FindingFilter = {},
): Promise<FindingRow[]> {
  const rows = await db
    .select({
      id: findings.id,
      projectId: findings.projectId,
      serverId: findings.serverId,
      ecosystem: findings.ecosystem,
      name: findings.name,
      version: findings.version,
      location: findings.location,
      purl: findings.purl,
      advisoryId: findings.advisoryId,
      aliases: advisories.aliases,
      summary: advisories.summary,
      severity: findings.severity,
      cvssScore: advisories.cvssScore,
      url: advisories.url,
      fixedVersions: findings.fixedVersions,
      firstFoundAt: findings.firstFoundAt,
    })
    .from(findings)
    .innerJoin(advisories, eq(advisories.id, findings.advisoryId))
    .innerJoin(
      servers,
      and(eq(servers.projectId, findings.projectId), eq(servers.id, findings.serverId)),
    )
    .innerJoin(projects, eq(projects.id, findings.projectId))
    .where(
      and(
        isNull(findings.resolvedAt),
        isNull(servers.archivedAt),
        isNull(projects.archivedAt),
        filter.projectId ? eq(findings.projectId, filter.projectId) : undefined,
      ),
    );

  const minimum = filter.minSeverity ? SEVERITY_RANK[filter.minSeverity] : 0;
  return rows
    .filter((row) => rank(row.severity) >= minimum)
    .sort(
      (a, b) =>
        rank(b.severity) - rank(a.severity) ||
        (b.cvssScore ?? 0) - (a.cvssScore ?? 0) ||
        compareFindingOrder(a, b),
    );
}

function rank(severity: string): number {
  return severity in SEVERITY_RANK
    ? SEVERITY_RANK[severity as AdvisorySeverity]
    : SEVERITY_RANK.unknown;
}

function fixedFor(
  advisory: typeof advisories.$inferSelect | undefined,
  item: InventoryItem,
): string[] {
  if (!advisory) return [];
  // An advisory fixed on several release lines lists a fix for each; older lines are no way out.
  return fixedVersions(
    advisory.details as Advisory,
    osvEcosystem(item.ecosystem) ?? item.ecosystem,
    item.name,
  ).filter((fixed) => compareVersions(fixed, item.version) > 0);
}

type Located = Pick<InventoryItem, 'projectId' | 'serverId' | 'ecosystem' | 'name' | 'location'>;

function componentKey(c: Located): string {
  return [c.projectId, c.serverId, c.ecosystem, c.name, c.location].join('|');
}

function findingKey(c: Located, advisoryId: string): FindingKey {
  return `${componentKey(c)}|${advisoryId}`;
}

function compareFindingOrder(
  a: Located & { advisoryId: string },
  b: Located & { advisoryId: string },
) {
  return findingKey(a, a.advisoryId).localeCompare(findingKey(b, b.advisoryId));
}

function sortFindings<T extends Located & { advisoryId: string }>(rows: T[]): T[] {
  return [...rows].sort(compareFindingOrder);
}

function uniqueBy<T>(values: T[], key: (value: T) => string): T[] {
  return [...new Map(values.map((v) => [key(v), v])).values()];
}
