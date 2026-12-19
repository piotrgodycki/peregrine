import type { ReadingV1Input } from '@peregrine/schema';
import type { Profile } from '../profile.js';
import { check, host, logGroup } from './common.js';

type Component = NonNullable<ReadingV1Input['components']>[number];

const APP = '/srv/shop';

/** Direct dependencies of a Next.js storefront, in versions used by the `healthy` scenario. */
const DIRECT: [string, string][] = [
  ['next', '15.5.7'],
  ['react', '19.1.2'],
  ['react-dom', '19.1.2'],
  ['@tanstack/react-query', '5.90.2'],
  ['zod', '4.1.12'],
  ['axios', '1.12.2'],
  ['stripe', '19.1.0'],
  ['next-auth', '4.24.11'],
  ['@sentry/nextjs', '10.17.0'],
  ['pino', '9.12.0'],
  ['lodash', '4.17.21'],
  ['date-fns', '4.1.0'],
  ['sharp', '0.34.4'],
];

const TRANSITIVE: [string, string][] = [
  ['@next/env', '15.5.7'],
  ['@swc/helpers', '0.5.15'],
  ['scheduler', '0.26.0'],
  ['follow-redirects', '1.15.11'],
  ['form-data', '4.0.4'],
  ['jose', '4.15.9'],
  ['cookie', '0.7.2'],
  ['semver', '7.7.2'],
  ['postcss', '8.5.6'],
  ['nanoid', '3.3.11'],
  ['picocolors', '1.1.1'],
  ['tslib', '2.8.1'],
];

/**
 * Versions with published advisories, used by the `vulnerable` scenario so that the
 * vulnerability step has something to find: next 14.1.0 (GHSA-fr5h-rqp8-mj6g, SSRF
 * in Server Actions), lodash 4.17.20 (CVE-2021-23337) and axios 1.5.1 (CVE-2023-45857, fixed in 1.6.0).
 */
const VULNERABLE: Record<string, string> = {
  next: '14.1.0',
  '@next/env': '14.1.0',
  lodash: '4.17.20',
  axios: '1.5.1',
};

export const nodeProfile: Profile = {
  name: 'node',
  defaultHostname: 'shop-web-1.example.com',
  generate(ctx) {
    const { scenario, random } = ctx;
    const version = (name: string, healthy: string) =>
      scenario === 'vulnerable' ? (VULNERABLE[name] ?? healthy) : healthy;
    const components: Component[] = [
      ...DIRECT.map(([name, v]): Component => ({
        ecosystem: 'npm',
        name,
        version: version(name, v),
        location: APP,
        direct: true,
      })),
      ...TRANSITIVE.map(([name, v]): Component => ({
        ecosystem: 'npm',
        name,
        version: version(name, v),
        location: APP,
        direct: false,
      })),
      { ecosystem: 'os', name: 'openssl', version: '3.0.13-0ubuntu3.6' },
      { ecosystem: 'os', name: 'nginx', version: '1.24.0-2ubuntu7.5' },
    ];

    const down = scenario === 'outage';
    const logs = [];
    if (scenario === 'degraded') {
      logs.push(
        logGroup(
          ctx,
          {
            source: 'pm2:shop-web',
            level: 'error',
            fingerprint: 'stripe-timeout',
            message:
              'Error: Request to Stripe timed out after 10000ms (POST /v1/payment_intents) at /srv/shop/.next/server/app/api/checkout/route.js',
          },
          random.int(12, 40),
        ),
        logGroup(
          ctx,
          {
            source: 'pm2:shop-web',
            level: 'warn',
            fingerprint: 'slow-render',
            message: 'Slow render of /products/[slug]: <n>ms',
          },
          random.int(50, 120),
        ),
      );
    }
    if (down) {
      logs.push(
        logGroup(
          ctx,
          {
            source: 'pm2:shop-web',
            level: 'fatal',
            fingerprint: 'heap-oom',
            message:
              'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
          },
          1,
        ),
      );
    }

    return {
      host: host(ctx, {
        cores: 4,
        memoryGb: 8,
        diskGb: 80,
        os: 'Ubuntu 24.04.1 LTS',
        baseLoad: 0.3,
      }),
      runtimes: [
        { name: 'node', version: '22.20.0' },
        { name: 'nginx', version: '1.24.0' },
      ],
      components,
      processes: [
        {
          name: 'shop-web',
          manager: 'pm2',
          status: down ? 'restarting' : 'running',
          ...(down
            ? {}
            : { pid: 2141, uptimeSeconds: 3 * 86_400 + ctx.tick * ctx.intervalSeconds }),
          restarts: down ? 15 + ctx.tick : 2,
          cpuPercent: down ? 0 : Math.round(random.between(5, scenario === 'degraded' ? 95 : 25)),
          memoryBytes: Math.round(
            random.between(450, scenario === 'degraded' ? 1900 : 700) * 1024 ** 2,
          ),
        },
        { name: 'nginx', manager: 'systemd', status: 'running', pid: 912 },
        {
          name: 'checkout-worker',
          manager: 'pm2',
          status: down ? 'failed' : 'running',
          ...(down ? {} : { pid: 2188 }),
        },
      ],
      checks: [
        check(ctx, 'storefront', `https://${ctx.hostname}/`, {
          down,
          slow: scenario === 'degraded',
        }),
        check(ctx, 'health', `https://${ctx.hostname}/api/health`, { down }),
      ],
      logs,
      platform: {
        node: {
          apps: [{ name: 'shop-web', path: APP, framework: 'nextjs', packageManager: 'pnpm' }],
        },
      },
    };
  },
};
