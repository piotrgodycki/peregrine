import { describe, expect, it } from 'vitest';
import { compareVersions } from './version.js';

const sorted = (versions: string[]) => [...versions].sort(compareVersions);

describe('compareVersions', () => {
  it('compares numeric segments as numbers', () => {
    expect(sorted(['15.10.0', '15.2.0', '9.0.0'])).toEqual(['9.0.0', '15.2.0', '15.10.0']);
    expect(compareVersions('15.2', '15.2.0')).toBe(0);
  });

  it('puts pre-releases before the release', () => {
    expect(
      sorted(['15.2.0', '15.2.0-canary.3', '15.2.0-rc.1', '15.2.0-beta.2', '15.2.0-alpha']),
    ).toEqual(['15.2.0-alpha', '15.2.0-beta.2', '15.2.0-canary.3', '15.2.0-rc.1', '15.2.0']);
    expect(sorted(['2.0.0', '2.0.0-SNAPSHOT', '2.0.0.M1'])).toEqual([
      '2.0.0-SNAPSHOT',
      '2.0.0.M1',
      '2.0.0',
    ]);
  });

  it('treats a release qualifier after the version as newer', () => {
    expect(compareVersions('33.3.1-jre', '33.3.1')).toBeGreaterThan(0);
    expect(compareVersions('3.0.13-0ubuntu3.6', '3.0.13-0ubuntu3.10')).toBeLessThan(0);
  });

  it('compares Debian epochs first and ignores a leading v', () => {
    expect(compareVersions('1:10.11.13', '10.12.0')).toBeGreaterThan(0);
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
  });
});
