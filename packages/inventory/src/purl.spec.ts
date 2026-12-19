import { describe, expect, it } from 'vitest';
import { formatPurl, purlForComponent, purlForRuntime } from './purl.js';

const ubuntu = { platform: 'linux' as const, name: 'Ubuntu 24.04.1 LTS' };

describe('purlForComponent', () => {
  it('builds npm PURLs, encoding the scope', () => {
    expect(purlForComponent({ ecosystem: 'npm', name: 'next', version: '15.1.0' }, ubuntu)).toBe(
      'pkg:npm/next@15.1.0',
    );
    expect(
      purlForComponent({ ecosystem: 'npm', name: '@sentry/nextjs', version: '10.17.0' }, ubuntu),
    ).toBe('pkg:npm/%40sentry/nextjs@10.17.0');
  });

  it('splits Maven coordinates and Composer vendors into namespace and name', () => {
    expect(
      purlForComponent(
        { ecosystem: 'maven', name: 'org.apache.commons:commons-text', version: '1.9' },
        ubuntu,
      ),
    ).toBe('pkg:maven/org.apache.commons/commons-text@1.9');
    expect(
      purlForComponent(
        { ecosystem: 'composer', name: 'phpmailer/phpmailer', version: '6.10.0' },
        ubuntu,
      ),
    ).toBe('pkg:composer/phpmailer/phpmailer@6.10.0');
  });

  it('types OS packages by distribution', () => {
    const openssl = { ecosystem: 'os' as const, name: 'openssl', version: '3.0.13-0ubuntu3.6' };

    expect(purlForComponent(openssl, ubuntu)).toBe(
      'pkg:deb/ubuntu/openssl@3.0.13-0ubuntu3.6?distro=ubuntu-24.04',
    );
    expect(
      purlForComponent(openssl, { platform: 'linux', name: 'Red Hat Enterprise Linux 9.4' }),
    ).toBe('pkg:rpm/redhat/openssl@3.0.13-0ubuntu3.6?distro=redhat-9.4');
    expect(purlForComponent(openssl, { platform: 'linux' })).toBe(
      'pkg:generic/openssl@3.0.13-0ubuntu3.6',
    );
  });

  it('uses documented types for WordPress, AEM and OSGi', () => {
    const at = (ecosystem: Parameters<typeof purlForComponent>[0]['ecosystem'], name: string) =>
      purlForComponent({ ecosystem, name, version: '1.0' }, ubuntu);

    expect(at('wordpress-core', 'wordpress')).toBe('pkg:wordpress/wordpress@1.0');
    expect(at('wordpress-plugin', 'contact-form-7')).toBe(
      'pkg:wordpress/plugin/contact-form-7@1.0',
    );
    expect(at('wordpress-theme', 'astra')).toBe('pkg:wordpress/theme/astra@1.0');
    expect(at('aem', 'aem-publish')).toBe('pkg:generic/adobe/aem-publish@1.0');
    expect(at('osgi', 'org.apache.sling.engine')).toBe('pkg:osgi/org.apache.sling.engine@1.0');
  });
});

describe('purlForRuntime', () => {
  it('names runtimes as generic packages', () => {
    expect(purlForRuntime({ name: 'node', version: '22.20.0' })).toBe('pkg:generic/node@22.20.0');
  });
});

describe('formatPurl', () => {
  it('encodes reserved characters and sorts qualifiers', () => {
    expect(
      formatPurl({
        type: 'generic',
        name: 'my lib',
        version: '1.0+build/2',
        qualifiers: { z: 'last', a: 'first value' },
      }),
    ).toBe('pkg:generic/my%20lib@1.0%2Bbuild%2F2?a=first%20value&z=last');
  });
});
