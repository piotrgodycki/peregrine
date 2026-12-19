import type { Reading } from '@peregrine/schema';

/*
 * Package URLs (https://github.com/package-url/purl-spec) identify a component across
 * ecosystems, so that one query or one advisory feed works for every project.
 *
 * Registered types are used where they exist (npm, maven, composer, deb, rpm, apk).
 * WordPress and OSGi have no registered type; `wordpress` and `osgi` are used instead,
 * and AEM is `generic/adobe`.
 */

export type ReadingComponent = Reading['components'][number];
export type ReadingRuntime = Reading['runtimes'][number];
export type HostOs = Reading['host']['os'];

export interface Purl {
  type: string;
  namespace?: string;
  name: string;
  version: string;
  qualifiers?: Record<string, string>;
}

interface Distribution {
  type: 'deb' | 'rpm' | 'apk';
  namespace: string;
}

const DISTRIBUTIONS: [RegExp, Distribution][] = [
  [/ubuntu/i, { type: 'deb', namespace: 'ubuntu' }],
  [/debian/i, { type: 'deb', namespace: 'debian' }],
  [/red hat|rhel/i, { type: 'rpm', namespace: 'redhat' }],
  [/rocky/i, { type: 'rpm', namespace: 'rocky' }],
  [/alma/i, { type: 'rpm', namespace: 'almalinux' }],
  [/centos/i, { type: 'rpm', namespace: 'centos' }],
  [/fedora/i, { type: 'rpm', namespace: 'fedora' }],
  [/amazon linux/i, { type: 'rpm', namespace: 'amzn' }],
  [/alpine/i, { type: 'apk', namespace: 'alpine' }],
];

export function formatPurl({ type, namespace, name, version, qualifiers = {} }: Purl): string {
  const path = namespace
    ? `${namespace.split('/').map(encodeSegment).join('/')}/${encodeSegment(name)}`
    : encodeSegment(name);
  const query = Object.keys(qualifiers)
    .sort()
    .map((key) => `${key}=${encodeSegment(qualifiers[key] ?? '')}`)
    .join('&');
  return `pkg:${type}/${path}@${encodeSegment(version)}${query ? `?${query}` : ''}`;
}

export function purlForComponent(component: ReadingComponent, os: HostOs): string {
  return formatPurl(componentPurl(component, os));
}

export function purlForRuntime(runtime: ReadingRuntime): string {
  return formatPurl({ type: 'generic', name: runtime.name, version: runtime.version });
}

function componentPurl({ ecosystem, name, version }: ReadingComponent, os: HostOs): Purl {
  switch (ecosystem) {
    case 'npm':
      return withNamespace('npm', name, '/', version);
    case 'maven':
      return withNamespace('maven', name, ':', version);
    case 'composer':
      return withNamespace('composer', name, '/', version);
    case 'wordpress-core':
      return { type: 'wordpress', name, version };
    case 'wordpress-plugin':
      return { type: 'wordpress', namespace: 'plugin', name, version };
    case 'wordpress-theme':
      return { type: 'wordpress', namespace: 'theme', name, version };
    case 'aem':
      return { type: 'generic', namespace: 'adobe', name, version };
    case 'osgi':
      return { type: 'osgi', name, version };
    case 'os':
      return osPackagePurl(name, version, os);
  }
}

/** `@scope/name`, `group:artifact` or `vendor/name`: the part before the separator is the namespace. */
function withNamespace(type: string, fullName: string, separator: string, version: string): Purl {
  const at = fullName.lastIndexOf(separator);
  if (at <= 0) return { type, name: fullName, version };
  return {
    type,
    namespace: fullName.slice(0, at),
    name: fullName.slice(at + separator.length),
    version,
  };
}

function osPackagePurl(name: string, version: string, os: HostOs): Purl {
  const distribution = DISTRIBUTIONS.find(([pattern]) => pattern.test(os.name ?? ''))?.[1];
  if (!distribution) return { type: 'generic', name, version };

  const release = /\d+(?:\.\d+)?/.exec(os.name ?? '')?.[0];
  return {
    ...distribution,
    name,
    version,
    ...(release ? { qualifiers: { distro: `${distribution.namespace}-${release}` } } : {}),
  };
}

// The PURL spec leaves ':' unencoded, which keeps Debian epochs (`1:10.11`) readable.
function encodeSegment(value: string): string {
  return encodeURIComponent(value).replaceAll('%3A', ':');
}
