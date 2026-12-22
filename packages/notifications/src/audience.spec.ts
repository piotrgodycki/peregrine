import { type LoadedConfig, loadConfig } from '@peregrine/config';
import { beforeAll, describe, expect, it } from 'vitest';
import { audienceFor } from './audience.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
let config: LoadedConfig;

beforeAll(async () => {
  const loaded = await loadConfig(EXAMPLE);
  if (!loaded.config) throw new Error('example configuration is invalid');
  config = loaded.config;
});

const emails = (audience: { to: { email: string }[] }) => audience.to.map((r) => r.email);

describe('audienceFor', () => {
  it('tells the owners in the roles the rule notifies', () => {
    // checkout-queue-stopped notifies devops: tomasz in shop-frontend.
    expect(audienceFor(config, 'shop-frontend', 'checkout-queue-stopped')).toEqual({
      to: [
        {
          personId: 'tomasz',
          name: 'Tomasz Kowalski',
          email: 'tomasz@example.com',
          slackUserId: 'U04TOMASZ01',
          discordUserId: '80351110224678913',
        },
      ],
      cc: [],
    });
  });

  it('tells every owner when the rule names no roles', () => {
    expect(emails(audienceFor(config, 'shop-frontend', 'known-vulnerability'))).toEqual([
      'anna@example.com',
      'tomasz@example.com',
    ]);
  });

  it('falls back to every owner when no one holds the roles in this project', () => {
    // replication-queue-stuck notifies backend and devops; company-blog has only backend.
    expect(emails(audienceFor(config, 'company-blog', 'replication-queue-stuck'))).toEqual([
      'ola@example.com',
    ]);
    // errors-spike notifies frontend and backend; corporate-site has backend (ola).
    expect(emails(audienceFor(config, 'corporate-site', 'errors-spike'))).toEqual([
      'ola@example.com',
    ]);
    const withoutRoles: LoadedConfig = {
      ...config,
      projects: config.projects.map((p) =>
        p.id === 'company-blog'
          ? { ...p, project: { ...p.project, owners: { devops: ['tomasz'] } } }
          : p,
      ),
    };
    expect(emails(audienceFor(withoutRoles, 'company-blog', 'errors-spike'))).toEqual([
      'tomasz@example.com',
    ]);
  });

  it('copies the project’s cc addresses once, leaving out owners', () => {
    const project = config.projects.find((p) => p.id === 'corporate-site');
    expect(project?.project.notifications.email?.cc).toBeDefined();
    const { cc } = audienceFor(config, 'corporate-site', 'agent-silent');
    expect(cc).toEqual(project?.project.notifications.email?.cc);
  });

  it('tells no one about a project that is not configured', () => {
    expect(audienceFor(config, 'gone', 'agent-silent')).toEqual({ to: [], cc: [] });
  });
});
