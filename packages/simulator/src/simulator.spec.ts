import { parseReading } from '@peregrine/schema';
import { describe, expect, it } from 'vitest';
import { sendReading } from './client.js';
import { Simulation } from './generate.js';
import { PROFILES, SCENARIOS } from './profile.js';
import { type Io, runSimulator } from './program.js';

const NOW = new Date('2026-12-18T10:00:00Z');

function simulation(profile: (typeof PROFILES)[number], scenario: (typeof SCENARIOS)[number]) {
  return new Simulation({ profile, scenario, intervalSeconds: 60, seed: 42 });
}

describe('Simulation', () => {
  for (const profile of PROFILES) {
    for (const scenario of SCENARIOS) {
      it(`${profile}/${scenario} produces valid readings`, () => {
        const sim = simulation(profile, scenario);
        for (let i = 0; i < 5; i++) {
          const result = parseReading(sim.next(new Date(NOW.getTime() + i * 60_000)));
          expect(result.ok ? 'valid' : result).toBe('valid');
        }
      });
    }
  }

  it('is reproducible with a seed and gives every reading a new id', () => {
    const a = simulation('aem', 'degraded');
    const b = simulation('aem', 'degraded');
    const first = a.next(NOW);

    expect(b.next(NOW)).toEqual(first);
    expect(a.next(NOW).readingId).not.toBe(first.readingId);
  });

  it('reports the server from examples/config by default', () => {
    expect(simulation('node', 'healthy').next(NOW).host.hostname).toBe('shop-web-1.example.com');
    expect(simulation('aem', 'healthy').next(NOW).host.hostname).toBe('aem-publish-1.example.com');
    expect(simulation('wordpress', 'healthy').next(NOW).host.hostname).toBe('blog.example.com');
  });

  it('uses versions with known advisories in the vulnerable scenario', () => {
    const versions = (profile: (typeof PROFILES)[number]) =>
      Object.fromEntries(
        (simulation(profile, 'vulnerable').next(NOW).components ?? []).map((c) => [
          c.name,
          c.version,
        ]),
      );

    expect(versions('node')).toMatchObject({ next: '14.1.0', lodash: '4.17.20' });
    expect(versions('aem')).toMatchObject({ 'org.apache.commons:commons-text': '1.9' });
    expect(versions('wordpress')).toMatchObject({ wordpress: '6.2', 'contact-form-7': '5.3.1' });
  });

  it('takes the application down in the outage scenario', () => {
    const reading = simulation('wordpress', 'outage').next(NOW);

    expect(reading.processes?.find((p) => p.name === 'php8.3-fpm')?.status).toBe('failed');
    expect(reading.checks?.every((c) => c.statusCode === undefined && c.error)).toBe(true);
    expect(reading.logs?.[0]?.fingerprint).toBe('fpm-socket-refused');
  });

  it('blocks the AEM replication queue when degraded, growing with each reading', () => {
    const sim = simulation('aem', 'degraded');
    const queue = () => sim.next(NOW).platform?.aem?.replicationQueues?.[0];

    const first = queue();
    expect(first).toMatchObject({ agent: 'flush', blocked: true });
    expect(queue()?.pending).toBeGreaterThan(first?.pending ?? Infinity);
  });
});

function response(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

describe('sendReading', () => {
  const reading = simulation('node', 'healthy').next(NOW);
  const sleeps: number[] = [];
  const sleep = (ms: number) => {
    sleeps.push(ms);
    return Promise.resolve();
  };

  it('resends the same reading after a network error and a 5xx', async () => {
    const bodies: string[] = [];
    const replies = [
      () => Promise.reject(new TypeError('fetch failed')),
      () => Promise.resolve(response(503, { message: 'unavailable' })),
      () => Promise.resolve(response(202, { status: 'accepted', warnings: [] })),
    ];
    sleeps.length = 0;

    const result = await sendReading(reading, {
      url: 'http://central',
      token: 'pgr_x',
      sleep,
      fetch: (_url, init) => {
        bodies.push(init?.body as string);
        const reply = replies.shift();
        if (!reply) throw new Error('too many requests');
        return reply();
      },
    });

    expect(result).toMatchObject({ ok: true, status: 202 });
    expect(new Set(bodies).size).toBe(1);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it('waits as long as Retry-After asks', async () => {
    sleeps.length = 0;
    const replies = [
      response(429, { error: 'rate_limited', message: 'slow down' }, { 'retry-after': '7' }),
      response(200, { status: 'duplicate' }),
    ];

    const result = await sendReading(reading, {
      url: 'http://central',
      token: 'pgr_x',
      sleep,
      fetch: () => Promise.resolve(replies.shift() ?? response(500, {})),
    });

    expect(result).toMatchObject({ ok: true, body: { status: 'duplicate' } });
    expect(sleeps).toEqual([7000]);
  });

  it('does not retry a rejected token', async () => {
    let calls = 0;

    const result = await sendReading(reading, {
      url: 'http://central',
      token: 'pgr_x',
      sleep,
      fetch: () => {
        calls++;
        return Promise.resolve(response(401, { error: 'invalid_token', message: 'revoked' }));
      },
    });

    expect(result).toMatchObject({ ok: false, status: 401, retryable: false });
    expect(calls).toBe(1);
  });
});

describe('runSimulator', () => {
  function io(): Io & { lines: string[]; errors: string[] } {
    const lines: string[] = [];
    const errors: string[] = [];
    return {
      lines,
      errors,
      out: (l) => lines.push(l),
      err: (l) => errors.push(l),
      sleep: () => Promise.resolve(),
      fetch: () => Promise.resolve(response(202, { status: 'accepted', warnings: [] })),
      now: () => NOW,
    };
  }
  const base = {
    profile: 'node' as const,
    scenario: 'healthy' as const,
    url: 'http://x',
    interval: '60s',
  };

  it('prints readings as JSON in a dry run, without a token', async () => {
    const out = io();

    expect(await runSimulator({ ...base, count: '2', seed: '1', dryRun: true }, {}, out)).toBe(0);
    expect(out.lines).toHaveLength(2);
    expect(JSON.parse(out.lines[0] ?? '')).toMatchObject({
      version: 1,
      agent: { name: 'peregrine-simulator' },
    });
  });

  it('backfills readings an interval apart, ending now, without waiting', async () => {
    const out = io();
    let slept = 0;
    out.sleep = () => {
      slept++;
      return Promise.resolve();
    };

    expect(await runSimulator({ ...base, count: '3', dryRun: true, backfill: true }, {}, out)).toBe(
      0,
    );
    expect(out.lines.map((l) => (JSON.parse(l) as { collectedAt: string }).collectedAt)).toEqual([
      '2026-12-18T09:58:00.000Z',
      '2026-12-18T09:59:00.000Z',
      '2026-12-18T10:00:00.000Z',
    ]);
    expect(slept).toBe(0);
    expect(await runSimulator({ ...base, count: '0', backfill: true }, {}, io())).toBe(1);
  });

  it('sends readings with the token from the environment', async () => {
    const out = io();

    expect(await runSimulator({ ...base, count: '3' }, { PEREGRINE_TOKEN: 'pgr_x' }, out)).toBe(0);
    expect(out.lines.every((l) => l.startsWith('✓ accepted'))).toBe(true);
  });

  it('requires a token and a valid interval', async () => {
    const out = io();

    expect(await runSimulator({ ...base, count: '1' }, {}, out)).toBe(1);
    expect(
      await runSimulator({ ...base, count: '1', interval: '1h' }, { PEREGRINE_TOKEN: 'x' }, out),
    ).toBe(1);
    expect(out.errors).toHaveLength(2);
  });
});
