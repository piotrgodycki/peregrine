import { describe, expect, it } from 'vitest';
import { InvalidEnvironmentError, loadEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgresql://peregrine:secret@localhost:5432/peregrine',
  REDIS_URL: 'redis://localhost:6379',
  CONFIG_DIR: '/config',
};

describe('loadEnv', () => {
  it('applies defaults for optional variables', () => {
    const env = loadEnv(valid);
    expect(env).toMatchObject({ NODE_ENV: 'development', HOST: '0.0.0.0', PORT: 3000 });
  });

  it('coerces PORT to a number', () => {
    expect(loadEnv({ ...valid, PORT: '8080' }).PORT).toBe(8080);
  });

  it('turns background jobs on and reads scan durations', () => {
    expect(loadEnv(valid)).toMatchObject({
      JOBS_ENABLED: true,
      JOBS_PREFIX: 'peregrine',
      VULN_SCAN_INTERVAL: 6 * 3600,
      VULN_SCAN_DELAY: 30,
      VULN_CACHE_TTL: 12 * 3600,
      OSV_API_URL: 'https://api.osv.dev/',
    });
    const env = loadEnv({ ...valid, JOBS_ENABLED: 'false', VULN_SCAN_INTERVAL: '30m' });
    expect(env.JOBS_ENABLED).toBe(false);
    expect(env.VULN_SCAN_INTERVAL).toBe(1800);
  });

  it('rejects a scan interval that is not a duration', () => {
    expect(() => loadEnv({ ...valid, VULN_SCAN_INTERVAL: '6 hours' })).toThrow(
      /VULN_SCAN_INTERVAL: use a duration like 30s/,
    );
  });

  it('takes the public address as an https origin', () => {
    const publicUrl = (PUBLIC_URL: string) => loadEnv({ ...valid, PUBLIC_URL }).PUBLIC_URL;
    expect(loadEnv(valid).PUBLIC_URL).toBeUndefined();
    expect(publicUrl('https://Peregrine.example.com/')).toBe('https://peregrine.example.com');
    expect(publicUrl('http://localhost:3000')).toBe('http://localhost:3000');
    expect(() => publicUrl('http://peregrine.example.com')).toThrow(/PUBLIC_URL: must use https/);
    expect(() => publicUrl('https://example.com/mcp')).toThrow(/only the scheme and host/);
  });

  it('reads more return addresses for AI apps', () => {
    const OAUTH_REDIRECT_URIS = 'https://ai.example.com/cb, cursor://mcp/callback';
    expect(loadEnv({ ...valid, OAUTH_REDIRECT_URIS }).OAUTH_REDIRECT_URIS).toEqual([
      'https://ai.example.com/cb',
      'cursor://mcp/callback',
    ]);
    expect(loadEnv(valid).OAUTH_REDIRECT_URIS).toEqual([]);
  });

  it('names every invalid variable', () => {
    try {
      loadEnv({ PORT: 'not-a-port', REDIS_URL: 'http://localhost' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidEnvironmentError);
      const { issues } = error as InvalidEnvironmentError;
      expect(issues.some((i) => i.startsWith('PORT:'))).toBe(true);
      expect(issues.some((i) => i.startsWith('DATABASE_URL:'))).toBe(true);
      expect(issues.some((i) => i.startsWith('REDIS_URL:'))).toBe(true);
    }
  });
});
