import type { FindingRow, InventoryRow } from '@peregrine/db';

/** A component of a project and the version each server runs. */
export interface ComponentVersions {
  key: string;
  ecosystem: string;
  name: string;
  location: string;
  /** Version by server; servers without the component are absent. */
  versions: Record<string, string>;
  /** Servers that run different versions of it. */
  differs: boolean;
  /** Servers on which its version has a known vulnerability. */
  vulnerable: string[];
}

/**
 * One row per component instead of one per server, so versions can be compared.
 * Vulnerable ones come first, then those whose versions differ.
 */
export function compareServers(
  inventory: InventoryRow[],
  findings: Pick<FindingRow, 'serverId' | 'ecosystem' | 'name' | 'location'>[],
): ComponentVersions[] {
  const keyOf = (c: { ecosystem: string; name: string; location: string }) =>
    JSON.stringify([c.ecosystem, c.name, c.location]);
  const rows = new Map<string, ComponentVersions>();
  for (const item of inventory) {
    const key = keyOf(item);
    const row = rows.get(key) ?? {
      key,
      ecosystem: item.ecosystem,
      name: item.name,
      location: item.location,
      versions: {},
      differs: false,
      vulnerable: [],
    };
    row.versions[item.serverId] = item.version;
    rows.set(key, row);
  }
  for (const finding of findings) {
    const row = rows.get(keyOf(finding));
    if (row && !row.vulnerable.includes(finding.serverId)) row.vulnerable.push(finding.serverId);
  }
  for (const row of rows.values()) row.differs = new Set(Object.values(row.versions)).size > 1;
  return [...rows.values()].sort(
    (a, b) =>
      Number(b.vulnerable.length > 0) - Number(a.vulnerable.length > 0) ||
      Number(b.differs) - Number(a.differs) ||
      a.name.localeCompare(b.name) ||
      a.ecosystem.localeCompare(b.ecosystem) ||
      a.location.localeCompare(b.location),
  );
}

/** An advisory for a package, with every server it affects. */
export interface GroupedFinding {
  key: string;
  severity: string;
  advisoryId: string;
  cve: string | undefined;
  summary: string;
  url: string;
  name: string;
  fixedVersions: string[];
  servers: { serverId: string; version: string }[];
}

export function groupFindings(findings: FindingRow[]): GroupedFinding[] {
  const groups = new Map<string, GroupedFinding>();
  for (const f of findings) {
    const key = JSON.stringify([f.advisoryId, f.ecosystem, f.name]);
    const group = groups.get(key) ?? {
      key,
      severity: f.severity,
      advisoryId: f.advisoryId,
      cve: f.aliases.find((alias) => alias.startsWith('CVE-')),
      summary: f.summary,
      url: f.url,
      name: f.name,
      fixedVersions: [],
      servers: [],
    };
    groups.set(key, group);
    for (const version of f.fixedVersions) {
      if (!group.fixedVersions.includes(version)) group.fixedVersions.push(version);
    }
    if (!group.servers.some((s) => s.serverId === f.serverId && s.version === f.version)) {
      group.servers.push({ serverId: f.serverId, version: f.version });
    }
  }
  return [...groups.values()];
}
