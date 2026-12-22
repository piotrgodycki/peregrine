import { All, Controller, Inject, Logger, Req, Res } from '@nestjs/common';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { LoadedConfig } from '@peregrine/config';
import { type Executor, projectAccess, verifyPersonToken } from '@peregrine/db';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { DATABASE, PEREGRINE_CONFIG } from '../runtime/tokens.js';
import { secretValues } from '../runtime/secrets.js';
import { createPeregrineMcpServer } from './peregrine-mcp.js';

const VERSION = '0.1.0';

/**
 * Peregrine's MCP server over Streamable HTTP, without sessions: every request carries
 * a person token and gets its own server instance, so any API instance can answer it.
 */
@Controller()
export class McpController {
  private readonly logger = new Logger('MCP');

  constructor(
    @Inject(DATABASE) private readonly db: Executor,
    @Inject(PEREGRINE_CONFIG) private readonly config: LoadedConfig,
  ) {}

  @All('mcp')
  async handle(@Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const person = token ? await verifyPersonToken(this.db, token) : undefined;
    if (!person) {
      await reply.status(401).header('WWW-Authenticate', 'Bearer').send({
        error: 'invalid_token',
        message:
          'Send a person token as `Authorization: Bearer <token>`. Issue one with `peregrine person token create <person>`.',
      });
      return;
    }
    if (request.method !== 'POST') {
      await reply
        .status(405)
        .header('Allow', 'POST')
        .send({
          jsonrpc: '2.0',
          error: { code: -32000, message: 'This MCP server has no sessions; use POST.' },
          id: null,
        });
      return;
    }

    const server = createPeregrineMcpServer({
      db: this.db,
      config: this.config,
      person,
      projectIds: (await projectAccess(this.db, person.personId)).projectIds,
      mask: {
        secrets: secretValues(
          this.config.secrets.map((s) => s.name),
          process.env,
        ),
      },
      version: VERSION,
    });
    // Without a session id generator the transport is stateless.
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    reply.hijack();
    reply.raw.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (error) {
      this.logger.error(`MCP request of ${person.personId} failed: ${String(error)}`);
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' });
        reply.raw.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal error' },
            id: null,
          }),
        );
      }
    }
  }
}
