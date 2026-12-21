import { describe, expect, it } from 'vitest';
import { parseReading, type ReadingV1Input, SUPPORTED_INGEST_VERSIONS } from '../index.js';

const minimal: ReadingV1Input = {
  version: 1,
  readingId: '6f1c1f0e-8d0b-4c64-9a4e-6d1e7f0c2a11',
  collectedAt: '2026-12-18T10:00:00.000Z',
  agent: { name: 'peregrine-agent', version: '0.1.0' },
  host: {
    hostname: 'shop-web-1.example.com',
    os: { platform: 'linux', name: 'Ubuntu 24.04.1 LTS' },
    uptimeSeconds: 86_400,
    cpu: { cores: 4, load: [0.4, 0.3, 0.2] },
    memory: { totalBytes: 8_000_000_000, usedBytes: 3_000_000_000 },
  },
};

describe('parseReading', () => {
  it('accepts a minimal reading and fills in empty lists', () => {
    const result = parseReading(minimal);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reading.components).toEqual([]);
    expect(result.reading.host.disks).toEqual([]);
    expect(result.reading.platform).toEqual({});
  });

  it('replaces characters PostgreSQL cannot store', () => {
    const result = parseReading({
      ...minimal,
      agent: { name: 'agent\0', version: '\ud83d\ude00 \ud83d' },
    });

    expect(result.ok && result.reading.agent).toEqual({
      name: 'agent\ufffd',
      version: '\ud83d\ude00 \ufffd',
    });
  });

  it('drops unknown fields, so newer agents work with an older central service', () => {
    const result = parseReading({ ...minimal, gpu: { model: 'none' } });

    expect(result.ok).toBe(true);
    expect(result.ok && 'gpu' in result.reading).toBe(false);
  });

  it('reports an unsupported version separately from invalid fields', () => {
    expect(parseReading({ ...minimal, version: 99 })).toEqual({
      ok: false,
      reason: 'unsupported-version',
      version: 99,
      supported: SUPPORTED_INGEST_VERSIONS,
    });
    expect(parseReading({ readingId: 'x' })).toMatchObject({
      reason: 'unsupported-version',
      version: undefined,
    });
    expect(parseReading('not json')).toMatchObject({ reason: 'unsupported-version' });
  });

  it('lists invalid fields by path', () => {
    const result = parseReading({
      ...minimal,
      readingId: 'not-a-uuid',
      components: [{ ecosystem: 'pip', name: 'django', version: '5.0' }],
    });

    expect(result.ok).toBe(false);
    if (result.ok || result.reason !== 'invalid') return;
    expect(result.issues.map((i) => i.path)).toEqual(['readingId', 'components.0.ecosystem']);
  });

  it('requires a time zone in timestamps', () => {
    const result = parseReading({ ...minimal, collectedAt: '2026-12-18 10:00:00' });

    expect(result).toMatchObject({ ok: false, issues: [{ path: 'collectedAt' }] });
  });
});
