import type { ReadingV1Input } from '@peregrine/schema';
import type { Profile } from '../profile.js';
import { check, host, logGroup } from './common.js';

type Component = NonNullable<ReadingV1Input['components']>[number];

const ROOT = '/var/www/blog';

const PLUGINS: [string, string, boolean][] = [
  ['woocommerce', '10.2.2', true],
  ['wordpress-seo', '26.1.1', true],
  ['contact-form-7', '6.1.2', true],
  ['wordfence', '8.1.0', true],
  ['wp-mail-smtp', '4.6.0', true],
  ['advanced-custom-fields', '6.6.1', true],
  ['wp-super-cache', '3.0.1', true],
  ['classic-editor', '1.6.7', false],
];

/**
 * Advisories for the `vulnerable` scenario: contact-form-7 5.3.1 (CVE-2020-35489,
 * unrestricted file upload), wp-file-manager 6.8 (CVE-2020-25213, remote code execution)
 * and WordPress 6.2 behind on security releases.
 */
const VULNERABLE_PLUGINS: Record<string, string> = { 'contact-form-7': '5.3.1' };

export const wordpressProfile: Profile = {
  name: 'wordpress',
  defaultHostname: 'blog.example.com',
  generate(ctx) {
    const { scenario, random } = ctx;
    const vulnerable = scenario === 'vulnerable';
    const down = scenario === 'outage';
    const degraded = scenario === 'degraded';
    const core = vulnerable ? '6.2' : '6.8.3';

    const plugins: [string, string, boolean][] = [
      ...PLUGINS,
      ...(vulnerable ? ([['wp-file-manager', '6.8', true]] as [string, string, boolean][]) : []),
    ];
    const components: Component[] = [
      { ecosystem: 'wordpress-core', name: 'wordpress', version: core, location: ROOT },
      ...plugins.map(([name, version, active]): Component => ({
        ecosystem: 'wordpress-plugin',
        name,
        version: vulnerable ? (VULNERABLE_PLUGINS[name] ?? version) : version,
        location: ROOT,
        active,
      })),
      {
        ecosystem: 'wordpress-theme',
        name: 'astra',
        version: '4.11.12',
        location: ROOT,
        active: true,
      },
      {
        ecosystem: 'wordpress-theme',
        name: 'twentytwentyfive',
        version: '1.3',
        location: ROOT,
        active: false,
      },
      {
        ecosystem: 'composer',
        name: 'phpmailer/phpmailer',
        version: '6.10.0',
        location: `${ROOT}/wp-includes`,
      },
      { ecosystem: 'os', name: 'php8.3-fpm', version: '8.3.6-0ubuntu0.24.04.5' },
      { ecosystem: 'os', name: 'mariadb-server', version: '1:10.11.13-0ubuntu0.24.04.1' },
    ];

    const logs = [];
    if (degraded) {
      logs.push(
        logGroup(
          ctx,
          {
            source: '/var/log/php8.3-fpm.log',
            level: 'warn',
            fingerprint: 'fpm-max-children',
            message:
              'WARNING: [pool www] server reached pm.max_children setting (<n>), consider raising it',
          },
          random.int(5, 20),
        ),
        logGroup(
          ctx,
          {
            source: `${ROOT}/wp-content/debug.log`,
            level: 'error',
            fingerprint: 'wc-db-deadlock',
            message:
              'WordPress database error Deadlock found when trying to get lock; try restarting transaction for query UPDATE wp_wc_product_meta_lookup',
          },
          random.int(3, 12),
        ),
      );
    }
    if (down) {
      logs.push(
        logGroup(
          ctx,
          {
            source: '/var/log/nginx/error.log',
            level: 'error',
            fingerprint: 'fpm-socket-refused',
            message:
              'connect() to unix:/run/php/php8.3-fpm.sock failed (111: Connection refused) while connecting to upstream',
          },
          random.int(100, 400),
        ),
      );
    }

    return {
      host: host(ctx, {
        cores: 2,
        memoryGb: 4,
        diskGb: 60,
        os: 'Ubuntu 24.04.1 LTS',
        baseLoad: 0.4,
      }),
      runtimes: [
        { name: 'php', version: '8.3.6' },
        { name: 'nginx', version: '1.24.0' },
        { name: 'mariadb', version: '10.11.13' },
      ],
      components,
      processes: [
        { name: 'nginx', manager: 'systemd', status: 'running', pid: 801 },
        {
          name: 'php8.3-fpm',
          manager: 'systemd',
          status: down ? 'failed' : 'running',
          ...(down ? {} : { pid: 822 }),
          cpuPercent: down ? 0 : Math.round(random.between(3, degraded ? 180 : 30)),
        },
        { name: 'mariadb', manager: 'systemd', status: 'running', pid: 760 },
      ],
      checks: [
        check(ctx, 'home', `https://${ctx.hostname}/`, { down, slow: degraded }),
        check(ctx, 'shop', `https://${ctx.hostname}/shop/`, { down, slow: degraded }),
      ],
      logs,
      platform: {
        wordpress: {
          version: core,
          multisite: false,
          updatesAvailable: { core: vulnerable, plugins: vulnerable ? 3 : 0, themes: 0 },
          overdueCronEvents: degraded ? 14 + ctx.tick : 0,
        },
      },
    };
  },
};
