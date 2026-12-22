import 'reflect-metadata';
import { createServer } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import {
  type OAuthClientProvider,
  UnauthorizedError,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createPersonToken, MIGRATIONS_FOLDER, revokePersonToken, schema } from '@peregrine/db';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { loadEnv } from '../src/config/env.js';
import { loadValidConfig, syncConfig } from '../src/runtime/prepare.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const silent = { log() {}, warn() {}, error() {} };

describe('signing in to the MCP server from an AI app', () => {
  let app: NestFastifyApplication;
  let client: PGlite;
  let db: PgliteDatabase<typeof schema>;
  let publicUrl: string;
  let mcpUrl: string;

  const start = async (url: string | undefined) => {
    const env = loadEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'fatal',
      DATABASE_URL: 'postgresql://peregrine:peregrine@localhost:5432/peregrine',
      REDIS_URL: 'redis://localhost:6379',
      JOBS_ENABLED: 'false',
      CONFIG_DIR: EXAMPLE,
      AGENT_SILENCE_CHECK_SECONDS: '0',
      ...(url ? { PUBLIC_URL: url } : {}),
    });
    const config = await loadValidConfig(env.CONFIG_DIR, silent);
    await syncConfig(db, config, undefined, silent);
    return createApp(env, { db, config });
  };

  beforeAll(async () => {
    client = new PGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    const port = await freePort();
    publicUrl = `http://127.0.0.1:${port}`;
    mcpUrl = `${publicUrl}/mcp`;
    app = await start(publicUrl);
    await app.listen(port, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
    await client.close();
  });

  /** An AI app as the MCP SDK implements one, keeping what the server gave it. */
  class TestApp implements OAuthClientProvider {
    readonly redirectUrl = CLAUDE;
    readonly clientMetadata = { client_name: 'Test app', redirect_uris: [CLAUDE] };
    signInUrl: URL | undefined;
    current: OAuthTokens | undefined;
    private client: OAuthClientInformationMixed | undefined;
    private verifier = '';

    state = () => 'state-1';
    clientInformation = () => this.client;
    saveClientInformation = (value: OAuthClientInformationMixed) => {
      this.client = value;
    };
    tokens = () => this.current;
    saveTokens = (value: OAuthTokens) => {
      this.current = value;
    };
    redirectToAuthorization = (url: URL) => {
      this.signInUrl = url;
    };
    saveCodeVerifier = (value: string) => {
      this.verifier = value;
    };
    codeVerifier = () => this.verifier;
  }

  const transportOf = (provider: TestApp) =>
    new StreamableHTTPClientTransport(new URL(mcpUrl), { authProvider: provider });

  async function openSignIn(provider: TestApp): Promise<URL> {
    const session = new Client({ name: 'test', version: '1.0.0' });
    await expect(session.connect(transportOf(provider))).rejects.toThrow(UnauthorizedError);
    if (!provider.signInUrl) throw new Error('the app should open the sign-in page');
    return provider.signInUrl;
  }

  /** Submits the sign-in form the way a browser does. */
  const submit = (signIn: URL, personToken: string) =>
    fetch(`${publicUrl}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      body: new URLSearchParams([...signIn.searchParams, ['person_token', personToken]]),
    });

  async function connect(personId: string) {
    const person = await createPersonToken(db, personId);
    const provider = new TestApp();
    const answer = await submit(await openSignIn(provider), person.token);
    const location = new URL(answer.headers.get('location') ?? '');
    const transport = transportOf(provider);
    await transport.finishAuth(location.searchParams.get('code') ?? '');
    return { person, provider, answer, location };
  }

  async function projectsSeenBy(provider: TestApp): Promise<string[]> {
    const session = new Client({ name: 'test', version: '1.0.0' });
    await session.connect(transportOf(provider));
    const result = (await session.callTool({ name: 'list_projects', arguments: {} })) as {
      content: { text: string }[];
    };
    await session.close();
    return (JSON.parse(result.content[0]?.text ?? '[]') as { id: string }[]).map((p) => p.id);
  }

  const register = (body: object) =>
    fetch(`${publicUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('connects an app that follows the MCP specification, as the person', async () => {
    const { answer, location, provider } = await connect('anna');

    expect(answer.status).toBe(303);
    expect(location.origin + location.pathname).toBe(CLAUDE);
    expect(location.searchParams.get('state')).toBe('state-1');
    expect(location.searchParams.get('iss')).toBe(publicUrl);
    expect(await projectsSeenBy(provider)).toContain('shop-frontend');
  });

  it('refreshes an expired access token without the person', async () => {
    const { provider } = await connect('anna');
    const before = provider.current;
    provider.current = { ...before, access_token: 'pgo_expired', token_type: 'Bearer' };

    expect(await projectsSeenBy(provider)).toContain('shop-frontend');
    expect(provider.current.refresh_token).not.toBe(before?.refresh_token);
  });

  it('disconnects the app when the person token is revoked', async () => {
    const { person, provider } = await connect('anna');
    await revokePersonToken(db, person.prefix);
    await expect(projectsSeenBy(provider)).rejects.toThrow();
  });

  it('points apps without a token to the sign-in', async () => {
    const metadata = `resource_metadata="${publicUrl}/.well-known/oauth-protected-resource/mcp"`;
    const without = await fetch(mcpUrl, { method: 'POST' });
    expect(without.status).toBe(401);
    expect(without.headers.get('www-authenticate')).toBe(`Bearer ${metadata}`);

    const expired = await fetch(mcpUrl, {
      method: 'POST',
      headers: { authorization: 'Bearer pgo_expired' },
    });
    expect(expired.headers.get('www-authenticate')).toBe(
      `Bearer error="invalid_token", ${metadata}`,
    );
  });

  it('shows who asks, and asks again after a wrong person token', async () => {
    const signIn = await openSignIn(new TestApp());
    signIn.searchParams.set('state', '"><script>alert(1)</script>');
    const page = await fetch(signIn);
    const html = await page.text();

    expect(page.status).toBe(200);
    expect(html).toContain('Claude wants to connect to Peregrine');
    expect(html).toContain('<strong>claude.ai</strong>');
    expect(html).not.toContain('<script>');
    expect(page.headers.get('content-security-policy')).toContain(
      "form-action 'self' https://claude.ai; frame-ancestors 'none'",
    );

    const refused = await submit(signIn, 'pgp_wrong');
    expect(refused.status).toBe(400);
    expect(refused.headers.get('location')).toBeNull();
    expect(await refused.text()).toContain('That token is not valid');
  });

  it('never redirects to an address it does not know', async () => {
    const signIn = await openSignIn(new TestApp());
    signIn.searchParams.set('redirect_uri', 'https://evil.example/callback');
    const { token } = await createPersonToken(db, 'anna');

    for (const response of [
      await fetch(signIn, { redirect: 'manual' }),
      await submit(signIn, token),
    ]) {
      expect(response.status).toBe(400);
      expect(response.headers.get('location')).toBeNull();
      expect(await response.text()).toContain('This app cannot connect');
    }
  });

  it('tells the app about a request without PKCE or for another server', async () => {
    const errorFor = async (change: (url: URL) => void) => {
      const signIn = await openSignIn(new TestApp());
      change(signIn);
      const response = await fetch(signIn, { redirect: 'manual' });
      expect(response.status).toBe(303);
      return new URL(response.headers.get('location') ?? '').searchParams.get('error');
    };
    expect(
      await errorFor((url) => {
        url.searchParams.delete('code_challenge');
      }),
    ).toBe('invalid_request');
    expect(
      await errorFor((url) => {
        url.searchParams.set('resource', 'https://other/mcp');
      }),
    ).toBe('invalid_target');
  });

  it('registers known apps, leaving out addresses it does not know', async () => {
    const known = await register({ redirect_uris: ['https://evil.example/', CLAUDE] });
    expect(known.status).toBe(201);
    expect(await known.json()).toMatchObject({
      redirect_uris: [CLAUDE],
      token_endpoint_auth_method: 'none',
    });

    const unknown = await register({ redirect_uris: ['https://evil.example/'] });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ error: 'invalid_redirect_uri' });
    expect((await register({})).status).toBe(400);
  });

  it('answers token errors with the codes apps react to', async () => {
    const errorOf = async (params: Record<string, string>) => {
      const response = await fetch(`${publicUrl}/oauth/token`, {
        method: 'POST',
        body: new URLSearchParams(params),
      });
      expect(response.status).toBe(400);
      return ((await response.json()) as { error: string }).error;
    };
    const refresh = { grant_type: 'refresh_token', refresh_token: 'pgf_unknown', client_id: 'x' };

    expect(await errorOf(refresh)).toBe('invalid_grant');
    expect(await errorOf({ ...refresh, resource: 'https://other/mcp' })).toBe('invalid_target');
    expect(await errorOf({ grant_type: 'refresh_token' })).toBe('invalid_request');
    expect(await errorOf({ grant_type: 'password' })).toBe('unsupported_grant_type');
  });

  it('is off without PUBLIC_URL, also for tokens issued before', async () => {
    const { provider } = await connect('anna');
    const off = await start(undefined);
    try {
      await off.init();
      await off.getHttpAdapter().getInstance().ready();
      const get = (url: string) => off.inject({ method: 'GET', url });
      expect((await get('/.well-known/oauth-authorization-server')).statusCode).toBe(404);
      expect((await get('/oauth/authorize')).statusCode).toBe(404);
      const response = await off.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${provider.current?.access_token ?? ''}` },
      });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
    } finally {
      await off.close();
    }
  });
});

/** The metadata names the public address, so the port must be known before the app starts. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}
