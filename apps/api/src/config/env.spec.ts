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
