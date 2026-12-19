import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fixedVersions, parseAdvisory } from './advisory.js';

const fixture = (id: string): unknown =>
  JSON.parse(readFileSync(new URL(`fixtures/${id}.json`, import.meta.url), 'utf8'));

describe('parseAdvisory', () => {
  it('reads an OSV record from the GitHub Advisory Database', () => {
    const advisory = parseAdvisory(fixture('GHSA-fr5h-rqp8-mj6g'));

    expect(advisory).toMatchObject({
      id: 'GHSA-fr5h-rqp8-mj6g',
      aliases: ['CVE-2024-34351'],
      summary: 'Next.js Server-Side Request Forgery in Server Actions',
      severity: 'high',
      cvssScore: 7.5,
      cvssVector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N',
      published: '2024-05-09T21:18:57Z',
      withdrawn: null,
      url: 'https://osv.dev/vulnerability/GHSA-fr5h-rqp8-mj6g',
    });
    expect(advisory.modified).toMatch(/^2026-/);
  });

  it('maps the GitHub rating MODERATE to medium', () => {
    expect(parseAdvisory(fixture('GHSA-wf5p-g6vw-rhxx')).severity).toBe('medium');
  });

  it('falls back to the CVSS vector, then to unknown', () => {
    const record = fixture('GHSA-599f-7c49-w659') as Record<string, unknown>;

    expect(parseAdvisory({ ...record, database_specific: {} }).severity).toBe('critical');
    expect(parseAdvisory({ ...record, database_specific: {}, severity: [] }).severity).toBe(
      'unknown',
    );
  });

  it('rejects something that is not an OSV record', () => {
    expect(() => parseAdvisory({ id: 1 })).toThrow('Invalid OSV record');
  });
});

describe('fixedVersions', () => {
  it('lists the versions that fix the affected package only', () => {
    const lodash = parseAdvisory(fixture('GHSA-35jh-r3h4-6jhm'));
    const axios = parseAdvisory(fixture('GHSA-wf5p-g6vw-rhxx'));
    const text = parseAdvisory(fixture('GHSA-599f-7c49-w659'));

    expect(fixedVersions(lodash, 'npm', 'lodash')).toEqual(['4.17.21']);
    expect(fixedVersions(lodash, 'npm', 'lodash.template')).toEqual([]);
    expect(fixedVersions(axios, 'npm', 'axios')).toEqual(['0.28.0', '1.6.0']);
    expect(fixedVersions(text, 'Maven', 'org.apache.commons:commons-text')).toEqual(['1.10.0']);
  });
});
