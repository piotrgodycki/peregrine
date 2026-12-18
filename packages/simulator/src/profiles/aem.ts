import type { ReadingV1Input } from '@peregrine/schema';
import type { Profile } from '../profile.js';
import { check, host, logGroup } from './common.js';

type Component = NonNullable<ReadingV1Input['components']>[number];

/** OSGi bundles of an AEM 6.5 publish instance (a sample of the ~600 a real one has). */
const BUNDLES: [string, string][] = [
  ['org.apache.sling.engine', '2.15.6'],
  ['org.apache.sling.servlets.get', '2.1.44'],
  ['org.apache.sling.models.impl', '1.6.4'],
  ['org.apache.sling.distribution.core', '0.5.6'],
  ['org.apache.jackrabbit.oak-core', '1.22.20'],
  ['org.apache.jackrabbit.oak-segment-tar', '1.22.20'],
  ['org.apache.felix.http.jetty', '4.2.26'],
  ['com.adobe.cq.core.wcm.components.core', '2.27.0'],
  ['com.adobe.granite.replication.core', '6.5.272'],
  ['com.day.cq.wcm.cq-wcm-core', '5.13.336'],
  ['com.fasterxml.jackson.core.jackson-databind', '2.17.2'],
  ['org.apache.commons.commons-text', '1.12.0'],
  ['com.example.corporate.core', '3.14.0'],
];

/** Libraries embedded in the project's own code package, from its Maven build. */
const MAVEN: [string, string][] = [
  ['org.apache.commons:commons-text', '1.12.0'],
  ['com.google.guava:guava', '33.3.1-jre'],
  ['org.jsoup:jsoup', '1.18.1'],
];

/**
 * Advisories for the `vulnerable` scenario: commons-text 1.9 (CVE-2022-42889,
 * "Text4Shell"), jackson-databind 2.9.10 (several deserialisation CVEs) and an AEM
 * service pack behind on security fixes.
 */
const VULNERABLE: Record<string, string> = {
  'org.apache.commons.commons-text': '1.9.0',
  'org.apache.commons:commons-text': '1.9',
  'com.fasterxml.jackson.core.jackson-databind': '2.9.10',
};

export const aemProfile: Profile = {
  name: 'aem',
  defaultHostname: 'aem-publish-1.example.com',
  generate(ctx) {
    const { scenario, random } = ctx;
    const vulnerable = scenario === 'vulnerable';
    const aemVersion = vulnerable ? '6.5.13.0' : '6.5.22.0';
    const v = (name: string, healthy: string) =>
      vulnerable ? (VULNERABLE[name] ?? healthy) : healthy;
    const down = scenario === 'outage';
    const degraded = scenario === 'degraded';

    const components: Component[] = [
      { ecosystem: 'aem', name: 'aem-publish', version: aemVersion },
      ...BUNDLES.map(([name, version]): Component => ({
        ecosystem: 'osgi',
        name,
        version: v(name, version),
        active: !(degraded && name === 'com.example.corporate.core'),
      })),
      ...MAVEN.map(([name, version]): Component => ({
        ecosystem: 'maven',
        name,
        version: v(name, version),
        location: 'corporate.all-3.14.0.zip',
        direct: true,
      })),
      { ecosystem: 'os', name: 'java-17-openjdk', version: '17.0.13+11' },
    ];

    const logs = [];
    if (degraded) {
      logs.push(
        logGroup(
          ctx,
          {
            source: 'crx-quickstart/logs/error.log',
            level: 'error',
            fingerprint: 'replication-blocked',
            message:
              'com.day.cq.replication.ReplicationException: Error while replicating: Connection refused to http://aem-dispatcher.example.com/dispatcher/invalidate.cache',
          },
          random.int(30, 90),
        ),
        logGroup(
          ctx,
          {
            source: 'crx-quickstart/logs/error.log',
            level: 'error',
            fingerprint: 'bundle-unresolved',
            message:
              'com.example.corporate.core [<n>]: Unable to resolve: missing requirement osgi.wiring.package=com.example.corporate.api',
          },
          1,
        ),
      );
    }
    if (down) {
      logs.push(
        logGroup(
          ctx,
          {
            source: 'crx-quickstart/logs/stdout.log',
            level: 'fatal',
            fingerprint: 'segmentstore-locked',
            message:
              'org.apache.jackrabbit.oak.segment.file.InvalidFileStoreVersionException: repository is locked by another process',
          },
          1,
        ),
      );
    }

    return {
      host: host(ctx, {
        cores: 8,
        memoryGb: 32,
        diskGb: 500,
        os: 'Red Hat Enterprise Linux 9.4',
        baseLoad: 0.35,
      }),
      runtimes: [{ name: 'java', version: '17.0.13', vendor: 'Red Hat' }],
      components,
      processes: [
        {
          name: 'aem-publish',
          manager: 'systemd',
          status: down ? 'failed' : 'running',
          ...(down
            ? {}
            : { pid: 4410, uptimeSeconds: 9 * 86_400 + ctx.tick * ctx.intervalSeconds }),
          cpuPercent: down ? 0 : Math.round(random.between(10, degraded ? 280 : 60)),
          memoryBytes: Math.round(random.between(10, degraded ? 15.5 : 12) * 1024 ** 3),
        },
      ],
      checks: [
        check(ctx, 'home', `https://${ctx.hostname}/content/corporate/en.html`, {
          down,
          slow: degraded,
        }),
        check(ctx, 'system-ready', `http://localhost:4503/systemready`, { down }),
      ],
      logs,
      platform: {
        aem: {
          role: 'publish',
          version: aemVersion,
          bundles: {
            total: 612,
            active: degraded ? 607 : 608,
            resolved: degraded ? 1 : 0,
            installed: degraded ? 1 : 0,
          },
          replicationQueues: [
            {
              agent: 'flush',
              pending: degraded ? 120 + ctx.tick * 15 : random.int(0, 2),
              blocked: degraded,
              ...(degraded ? { oldestItemAgeSeconds: 900 + ctx.tick * ctx.intervalSeconds } : {}),
            },
          ],
        },
      },
    };
  },
};
