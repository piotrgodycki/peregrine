import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  Inject,
  NotFoundException,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  createAuthorizationCode,
  exchangeAuthorizationCode,
  type Executor,
  OAuthGrantError,
  type OAuthTokens,
  refreshOAuthTokens,
} from '@peregrine/db';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { ENV, type Env } from '../config/env.js';
import { DATABASE } from '../runtime/tokens.js';
import { authorizePage, contentSecurityPolicy, errorPage } from './authorize-page.js';
import { mcpUrl } from './mcp-url.js';
import { redirectTarget } from './redirect-uris.js';

const registration = z.object({
  redirect_uris: z.array(z.string().max(2_000)).min(1).max(50),
  client_name: z.string().max(200).optional(),
});

const authorization = z.object({
  response_type: z.literal('code'),
  client_id: z.string().min(1).max(2_000),
  redirect_uri: z.string().max(2_000),
  code_challenge: z.string().regex(/^[\w-]{43}$/),
  code_challenge_method: z.literal('S256'),
  state: z.string().max(4_000).optional(),
  resource: z.string().optional(),
});
type Authorization = z.infer<typeof authorization>;

const tokenRequest = z.discriminatedUnion('grant_type', [
  z.object({
    grant_type: z.literal('authorization_code'),
    code: z.string(),
    client_id: z.string(),
    redirect_uri: z.string().optional(),
    code_verifier: z.string(),
    resource: z.string().optional(),
  }),
  z.object({
    grant_type: z.literal('refresh_token'),
    refresh_token: z.string(),
    client_id: z.string(),
    resource: z.string().optional(),
  }),
]);

/**
 * OAuth sign-in for the MCP server, as the MCP authorization specification describes it, so
 * people can add Peregrine to Claude, ChatGPT and other apps with their own accounts.
 * Peregrine is its own authorization server; people sign in with their person token.
 */
@Controller()
export class OAuthController {
  constructor(
    @Inject(DATABASE) private readonly db: Executor,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get(['.well-known/oauth-protected-resource', '.well-known/oauth-protected-resource/mcp'])
  protectedResource() {
    const issuer = this.issuer();
    return {
      resource: mcpUrl(issuer),
      resource_name: 'Peregrine',
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
    };
  }

  @Get('.well-known/oauth-authorization-server')
  authorizationServer() {
    const issuer = this.issuer();
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
    };
  }

  /**
   * Gives an app its client id. Nothing is stored: apps have no secret, and what a code is
   * for is checked against the return addresses Peregrine trusts.
   */
  @Post('oauth/register')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  register(@Body() body: unknown) {
    this.issuer();
    const parsed = registration.safeParse(body);
    if (!parsed.success) {
      throw oauthError('invalid_client_metadata', z.prettifyError(parsed.error));
    }
    // Some apps list more addresses than they use; the unknown ones are left out.
    const redirectUris = parsed.data.redirect_uris.filter((uri) => this.targetOf(uri));
    if (redirectUris.length === 0) {
      throw oauthError(
        'invalid_redirect_uri',
        'Peregrine does not know this app. Add its address to OAUTH_REDIRECT_URIS.',
      );
    }
    return {
      client_id: randomUUID(),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(parsed.data.client_name ? { client_name: parsed.data.client_name } : {}),
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  @Get('oauth/authorize')
  async showSignIn(@Query() query: unknown, @Res() reply: FastifyReply): Promise<void> {
    const request = await this.readAuthorization(query, reply);
    if (request) await this.sendSignIn(reply, request, false);
  }

  @Post('oauth/authorize')
  async signIn(@Body() body: unknown, @Res() reply: FastifyReply): Promise<void> {
    const request = await this.readAuthorization(body, reply);
    if (!request) return;
    const personToken = z.object({ person_token: z.string() }).safeParse(body);
    const code = personToken.success
      ? await createAuthorizationCode(this.db, {
          personToken: personToken.data.person_token.trim(),
          clientId: request.client_id,
          redirectUri: request.redirect_uri,
          codeChallenge: request.code_challenge,
        })
      : undefined;
    if (!code) {
      await this.sendSignIn(reply, request, true);
      return;
    }
    await this.redirect(reply, this.answerUrl(request.redirect_uri, request.state, { code }));
  }

  @Post('oauth/token')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async token(@Body() body: unknown) {
    const issuer = this.issuer();
    const parsed = tokenRequest.safeParse(body);
    if (!parsed.success) {
      const { success: known } = z
        .object({ grant_type: z.enum(['authorization_code', 'refresh_token']) })
        .safeParse(body);
      throw oauthError(
        known ? 'invalid_request' : 'unsupported_grant_type',
        z.prettifyError(parsed.error),
      );
    }
    const request = parsed.data;
    if (request.resource !== undefined && request.resource !== mcpUrl(issuer)) {
      throw oauthError('invalid_target', `The only resource is ${mcpUrl(issuer)}.`);
    }

    let tokens: OAuthTokens;
    try {
      tokens =
        request.grant_type === 'authorization_code'
          ? await exchangeAuthorizationCode(this.db, {
              code: request.code,
              clientId: request.client_id,
              redirectUri: request.redirect_uri,
              codeVerifier: request.code_verifier,
            })
          : await refreshOAuthTokens(this.db, {
              refreshToken: request.refresh_token,
              clientId: request.client_id,
            });
    } catch (error) {
      if (error instanceof OAuthGrantError) throw oauthError('invalid_grant', error.message);
      throw error;
    }
    return {
      access_token: tokens.accessToken,
      token_type: 'Bearer',
      expires_in: tokens.expiresInSeconds,
      refresh_token: tokens.refreshToken,
    };
  }

  /**
   * The checked request, or undefined once an error was sent: as a page while the return
   * address is not trusted, and to the app after that.
   */
  private async readAuthorization(
    params: unknown,
    reply: FastifyReply,
  ): Promise<Authorization | undefined> {
    const issuer = this.issuer();
    const address = z.object({ redirect_uri: z.string() }).safeParse(params);
    if (!address.success || !this.targetOf(address.data.redirect_uri)) {
      await this.sendPage(
        reply.status(400),
        errorPage(
          'Its return address is not one Peregrine knows. An administrator can add it to OAUTH_REDIRECT_URIS.',
        ),
      );
      return undefined;
    }

    const parsed = authorization.safeParse(params);
    let error: string | undefined;
    if (!parsed.success) error = 'invalid_request';
    else if (parsed.data.resource !== undefined && parsed.data.resource !== mcpUrl(issuer)) {
      error = 'invalid_target';
    }
    if (parsed.success && !error) return parsed.data;

    const state = z.object({ state: z.string() }).safeParse(params).data?.state;
    await this.redirect(
      reply,
      this.answerUrl(address.data.redirect_uri, state, { error: error ?? 'invalid_request' }),
    );
    return undefined;
  }

  private async sendSignIn(
    reply: FastifyReply,
    request: Authorization,
    invalidToken: boolean,
  ): Promise<void> {
    const target = this.targetOf(request.redirect_uri);
    if (!target) throw new Error('The return address was checked before');
    const cancelUrl = this.answerUrl(request.redirect_uri, request.state, {
      error: 'access_denied',
    });
    const fields: Record<string, string> = {};
    for (const [name, value] of Object.entries(request)) {
      if (value !== undefined) fields[name] = value;
    }
    await this.sendPage(
      reply.status(invalidToken ? 400 : 200),
      authorizePage({ target, fields, cancelUrl, invalidToken }),
      target.formAction,
    );
  }

  private async sendPage(reply: FastifyReply, html: string, formAction?: string): Promise<void> {
    await reply
      .header('Content-Type', 'text/html; charset=utf-8')
      .header('Content-Security-Policy', contentSecurityPolicy(formAction))
      .header('X-Frame-Options', 'DENY')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('Cache-Control', 'no-store')
      .send(html);
  }

  private async redirect(reply: FastifyReply, url: string): Promise<void> {
    await reply
      .header('Cache-Control', 'no-store')
      .header('Referrer-Policy', 'no-referrer')
      .redirect(url, 303);
  }

  /** The return address with an answer. `iss` lets the app notice another server's answer. */
  private answerUrl(
    redirectUri: string,
    state: string | undefined,
    answer: { code: string } | { error: string },
  ): string {
    const url = new URL(redirectUri);
    const params = { ...answer, ...(state === undefined ? {} : { state }), iss: this.issuer() };
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    return url.href;
  }

  private targetOf(redirectUri: string) {
    return redirectTarget(redirectUri, this.env.OAUTH_REDIRECT_URIS);
  }

  private issuer(): string {
    if (!this.env.PUBLIC_URL) throw new NotFoundException();
    return this.env.PUBLIC_URL;
  }
}

function oauthError(error: string, description: string): HttpException {
  return new HttpException({ error, error_description: description }, 400);
}
