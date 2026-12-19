import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createOsvClient, OsvError, osvEcosystem } from './osv-client.js';

const record = (id: string): unknown =>
  JSON.parse(readFileSync(new URL(`fixtures/${id}.json`, import.meta.url), 'utf8'));

interface Call {
  url: string;
  body: unknown;
}

function fakeFetch(handler: (url: string, body: unknown) => Response) {
  const calls: Call[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const body: unknown = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ url, body });
    return Promise.resolve(handler(url, body));
  };
  return { calls, fetch: fetch };
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

describe('osvEcosystem', () => {
  it('maps inventory ecosystems that OSV covers', () => {
    expect(['npm', 'maven', 'composer', 'wordpress-plugin', 'runtime'].map(osvEcosystem)).toEqual([
      'npm',
      'Maven',
      'Packagist',
      undefined,
      undefined,
    ]);
  });
});

describe('queryBatch', () => {
  it('asks for many package versions at once and keeps their order', async () => {
    const { calls, fetch } = fakeFetch(() =>
      json({
        results: [{ vulns: [{ id: 'GHSA-fr5h-rqp8-mj6g', modified: '2026-09-10T03:50:00Z' }] }, {}],
      }),
    );
    const osv = createOsvClient({ fetch });

    const results = await osv.queryBatch([
      { ecosystem: 'npm', name: 'next', version: '14.1.0' },
      { ecosystem: 'npm', name: 'zod', version: '4.1.12' },
    ]);

    expect(results).toEqual([
      [{ id: 'GHSA-fr5h-rqp8-mj6g', modified: '2026-09-10T03:50:00Z' }],
      [],
    ]);
    expect(calls).toEqual([
      {
        url: 'https://api.osv.dev/v1/querybatch',
        body: {
          queries: [
            { package: { ecosystem: 'npm', name: 'next' }, version: '14.1.0' },
            { package: { ecosystem: 'npm', name: 'zod' }, version: '4.1.12' },
          ],
        },
      },
    ]);
  });

  it('splits large inventories into batches', async () => {
    const { calls, fetch } = fakeFetch((_url, body) =>
      json({ results: (body as { queries: unknown[] }).queries.map(() => ({})) }),
    );
    const osv = createOsvClient({ fetch, batchSize: 2 });

    const results = await osv.queryBatch(
      ['a', 'b', 'c', 'd', 'e'].map((name) => ({ ecosystem: 'npm', name, version: '1.0.0' })),
    );

    expect(results).toHaveLength(5);
    expect(calls.map((c) => (c.body as { queries: unknown[] }).queries.length)).toEqual([2, 2, 1]);
  });

  it('follows page tokens only for the queries that have more', async () => {
    const { calls, fetch } = fakeFetch((_url, body) => {
      const [first] = (body as { queries: { page_token?: string }[] }).queries;
      return first?.page_token
        ? json({ results: [{ vulns: [{ id: 'B', modified: 'm' }] }] })
        : json({
            results: [{ vulns: [{ id: 'A', modified: 'm' }], next_page_token: 't1' }, {}],
          });
    });
    const osv = createOsvClient({ fetch });

    const results = await osv.queryBatch([
      { ecosystem: 'npm', name: 'next', version: '9.0.0' },
      { ecosystem: 'npm', name: 'zod', version: '4.0.0' },
    ]);

    expect(results.map((r) => r.map((v) => v.id))).toEqual([['A', 'B'], []]);
    expect(calls[1]?.body).toEqual({
      queries: [
        { package: { ecosystem: 'npm', name: 'next' }, version: '9.0.0', page_token: 't1' },
      ],
    });
  });

  it('reports a failed request with its status', async () => {
    const { fetch } = fakeFetch(() => json({ message: 'unavailable' }, 503));
    const osv = createOsvClient({ fetch });

    await expect(
      osv.queryBatch([{ ecosystem: 'npm', name: 'next', version: '1.0.0' }]),
    ).rejects.toThrow(new OsvError('OSV request to /v1/querybatch failed with status 503'));
  });
});

describe('getAdvisory', () => {
  it('fetches and parses one advisory', async () => {
    const { calls, fetch } = fakeFetch(() => json(record('GHSA-35jh-r3h4-6jhm')));
    const osv = createOsvClient({ fetch, baseUrl: 'http://osv.local/' });

    const advisory = await osv.getAdvisory('GHSA-35jh-r3h4-6jhm');

    expect(advisory.aliases).toEqual(['CVE-2021-23337']);
    expect(calls[0]?.url).toBe('http://osv.local/v1/vulns/GHSA-35jh-r3h4-6jhm');
  });
});
