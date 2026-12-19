import { z } from 'zod';
import { type Advisory, parseAdvisory } from './advisory.js';

/*
 * Client for the OSV API (https://google.github.io/osv.dev/api/). OSV aggregates the
 * GitHub Advisory Database with other sources, so one client covers npm, Maven and
 * Packagist.
 */

/** Inventory ecosystems OSV covers, with OSV's name for each. */
const OSV_ECOSYSTEMS: Record<string, string> = {
  npm: 'npm',
  maven: 'Maven',
  composer: 'Packagist',
};

export function osvEcosystem(inventoryEcosystem: string): string | undefined {
  return OSV_ECOSYSTEMS[inventoryEcosystem];
}

export interface PackageQuery {
  /** OSV ecosystem name, e.g. `npm`, `Maven`, `Packagist`. */
  ecosystem: string;
  name: string;
  version: string;
}

export interface VulnerabilityRef {
  id: string;
  modified: string;
}

export interface OsvClient {
  /** Advisories affecting each package version, in the order of the queries. */
  queryBatch(queries: PackageQuery[]): Promise<VulnerabilityRef[][]>;
  getAdvisory(id: string): Promise<Advisory>;
}

export interface OsvClientOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Queries per request; OSV pages results beyond about 1,000 per query and 3,000 per batch. */
  batchSize?: number;
  timeoutMs?: number;
}

export class OsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OsvError';
  }
}

const batchResponse = z.object({
  results: z.array(
    z.object({
      vulns: z.array(z.object({ id: z.string(), modified: z.string() })).default([]),
      next_page_token: z.string().optional(),
    }),
  ),
});

interface WireQuery {
  package: { ecosystem: string; name: string };
  version: string;
  page_token?: string;
}

export function createOsvClient(options: OsvClientOptions = {}): OsvClient {
  const baseUrl = options.baseUrl ?? 'https://api.osv.dev/';
  const doFetch = options.fetch ?? fetch;
  const batchSize = options.batchSize ?? 500;
  const timeoutMs = options.timeoutMs ?? 30_000;

  async function request(path: string, body?: unknown): Promise<unknown> {
    const response = await doFetch(new URL(path, baseUrl).toString(), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'peregrine' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new OsvError(`OSV request to /${path} failed with status ${response.status}`);
    }
    return response.json();
  }

  async function queryChunk(queries: WireQuery[]): Promise<VulnerabilityRef[][]> {
    const results = queries.map((): VulnerabilityRef[] => []);
    let pending = queries.map((query, index) => ({ query, index }));

    while (pending.length > 0) {
      const raw = await request('v1/querybatch', { queries: pending.map((p) => p.query) });
      const response = batchResponse.parse(raw);
      const next: typeof pending = [];
      pending.forEach((item, position) => {
        const result = response.results[position];
        if (!result) throw new OsvError('OSV returned fewer results than queries');
        results[item.index]?.push(...result.vulns);
        if (result.next_page_token) {
          next.push({ ...item, query: { ...item.query, page_token: result.next_page_token } });
        }
      });
      pending = next;
    }
    return results;
  }

  return {
    async queryBatch(queries) {
      const results: VulnerabilityRef[][] = [];
      for (let i = 0; i < queries.length; i += batchSize) {
        const chunk = queries
          .slice(i, i + batchSize)
          .map((q): WireQuery => ({
            package: { ecosystem: q.ecosystem, name: q.name },
            version: q.version,
          }));
        results.push(...(await queryChunk(chunk)));
      }
      return results;
    },

    async getAdvisory(id) {
      return parseAdvisory(await request(`v1/vulns/${encodeURIComponent(id)}`));
    },
  };
}
