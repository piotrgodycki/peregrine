import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Logger,
  Param,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ChatError,
  deleteConversation,
  type Executor,
  getConversation,
  listConversations,
  renameConversation,
  verifyPersonToken,
} from '@peregrine/db';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { DATABASE } from '../runtime/tokens.js';
import { type ChatEvent, ChatService, ChatUnavailable, type Person } from './chat.service.js';

const conversationId = z.uuid();

const timeZone = z.string().refine((zone) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}, 'is not a time zone');

const questionBody = z.strictObject({
  text: z.string().trim().min(1).max(8_000),
  conversationId: conversationId.optional(),
  replaces: z.number().int().positive().optional(),
  project: z.string().min(1).optional(),
  timeZone: timeZone.default('UTC'),
});

const renameBody = z.strictObject({ title: z.string().trim().min(1).max(120) });

/** Keeps proxies from closing the connection while the model thinks or a tool runs. */
const KEEP_ALIVE_MS = 15_000;

/**
 * The panel's chat. Requests carry a person token, like those to the MCP server, and
 * reach only that person's conversations.
 */
@Controller('v1/chat')
export class ChatController {
  private readonly logger = new Logger('Chat');

  constructor(
    @Inject(DATABASE) private readonly db: Executor,
    @Inject(ChatService) private readonly chat: ChatService,
  ) {}

  @Get()
  async status(@Req() request: FastifyRequest) {
    const { personId } = await this.authenticate(request);
    return this.chat.available
      ? { available: true, projects: await this.chat.projectsFor(personId) }
      : { available: false, projects: [] };
  }

  @Get('conversations')
  async list(@Req() request: FastifyRequest) {
    const { personId } = await this.authenticate(request);
    return { conversations: await listConversations(this.db, personId) };
  }

  @Get('conversations/:id')
  async get(@Req() request: FastifyRequest, @Param('id') id: string) {
    const { personId } = await this.authenticate(request);
    const found = conversationId.safeParse(id).success
      ? await getConversation(this.db, personId, id)
      : undefined;
    if (!found) throw notFound();
    return found;
  }

  @Patch('conversations/:id')
  @HttpCode(204)
  async rename(@Req() request: FastifyRequest, @Param('id') id: string, @Body() body: unknown) {
    const { personId } = await this.authenticate(request);
    const { title } = parse(renameBody, body);
    const done =
      conversationId.safeParse(id).success &&
      (await renameConversation(this.db, personId, id, title));
    if (!done) throw notFound();
  }

  @Delete('conversations/:id')
  @HttpCode(204)
  async remove(@Req() request: FastifyRequest, @Param('id') id: string) {
    const { personId } = await this.authenticate(request);
    const done =
      conversationId.safeParse(id).success && (await deleteConversation(this.db, personId, id));
    if (!done) throw notFound();
  }

  /** Answers a question as server-sent events, each a JSON `ChatEvent`. */
  @Post('answers')
  async answer(
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body() body: unknown,
  ): Promise<void> {
    const person = await this.authenticate(request);
    const question = parse(questionBody, body);

    const stop = new AbortController();
    const { raw } = reply;
    raw.on('close', () => {
      stop.abort();
    });
    let keepAlive: NodeJS.Timeout | undefined;
    const send = (event: ChatEvent) => {
      if (!raw.headersSent) {
        reply.hijack();
        raw.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store, no-transform',
          'x-accel-buffering': 'no',
        });
        keepAlive = setInterval(() => raw.write(':\n\n'), KEEP_ALIVE_MS);
      }
      if (!raw.destroyed) raw.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    try {
      await this.chat.answer(person, question, stop.signal, send);
      raw.end();
    } catch (error) {
      if (raw.headersSent) {
        this.logger.error(`Answering failed: ${String(error)}`);
        send({ type: 'end', status: 'failed', messageId: null });
        raw.end();
      } else if (error instanceof ChatUnavailable) {
        throw new HttpException({ error: error.code, message: error.message }, error.status);
      } else if (error instanceof ChatError) {
        throw notFound();
      } else {
        throw error;
      }
    } finally {
      clearInterval(keepAlive);
    }
  }

  private async authenticate(request: FastifyRequest): Promise<Person> {
    const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const person = token ? await verifyPersonToken(this.db, token) : undefined;
    if (!person) {
      throw new HttpException({ error: 'invalid_token', message: 'Send a person token.' }, 401);
    }
    return person;
  }
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  throw new HttpException(
    { error: 'invalid_request', message: z.prettifyError(result.error) },
    400,
  );
}

function notFound(): HttpException {
  return new HttpException({ error: 'not_found', message: 'There is no such conversation.' }, 404);
}
