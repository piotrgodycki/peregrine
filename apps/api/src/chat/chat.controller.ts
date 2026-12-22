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
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ChatError,
  ChatFileError,
  deleteConversation,
  type Executor,
  getChatFiles,
  getConversation,
  listConversations,
  renameConversation,
  verifyPersonToken,
} from '@peregrine/db';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isTimeZone } from '../mcp/peregrine-mcp.js';
import { DATABASE } from '../runtime/tokens.js';
import { MAX_FILES_PER_QUESTION, UnsupportedFile } from './chat-files.js';
import { type ChatEvent, ChatService, ChatUnavailable, type Person } from './chat.service.js';

const conversationId = z.uuid();
const fileId = z.uuid();

const questionBody = z.strictObject({
  text: z.string().trim().min(1).max(8_000),
  conversationId: conversationId.optional(),
  replaces: z.number().int().positive().optional(),
  project: z.string().min(1).optional(),
  files: z.array(fileId).max(MAX_FILES_PER_QUESTION).optional(),
  timeZone: z.string().refine(isTimeZone, 'is not a time zone').default('UTC'),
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

  /** Stores a file to attach to a question; the body is its content. */
  @Post('files')
  async upload(@Req() request: FastifyRequest, @Query('name') name: unknown) {
    const { personId } = await this.authenticate(request);
    if (!Buffer.isBuffer(request.body)) {
      throw new HttpException(
        { error: 'invalid_request', message: 'Send the file as application/octet-stream.' },
        400,
      );
    }
    try {
      return await this.chat.addFile(personId, typeof name === 'string' ? name : '', request.body);
    } catch (error) {
      if (error instanceof UnsupportedFile) {
        throw new HttpException({ error: error.code, message: error.message }, 415);
      }
      if (error instanceof ChatUnavailable) throw unavailable(error);
      throw error;
    }
  }

  @Get('files/:id')
  async file(
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
    @Param('id') id: string,
  ): Promise<void> {
    const { personId } = await this.authenticate(request);
    const [file] = fileId.safeParse(id).success ? await getChatFiles(this.db, personId, [id]) : [];
    if (!file) throw notFound('file');
    // Only images open in the browser; the rest is downloaded.
    const disposition = file.kind === 'image' ? 'inline' : 'attachment';
    await reply
      .header('content-type', file.kind === 'text' ? 'text/plain; charset=utf-8' : file.mediaType)
      .header(
        'content-disposition',
        `${disposition}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, '_')}`,
      )
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store')
      .send(file.data);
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
        throw unavailable(error);
      } else if (error instanceof ChatFileError) {
        throw new HttpException({ error: 'file_gone', message: error.message }, 400);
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

function unavailable({ code, message, status }: ChatUnavailable): HttpException {
  return new HttpException({ error: code, message }, status);
}

function notFound(what = 'conversation'): HttpException {
  return new HttpException({ error: 'not_found', message: `There is no such ${what}.` }, 404);
}
