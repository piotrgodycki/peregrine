import { setTimeout } from 'node:timers/promises';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  type AiProvider,
  CHAT_INSTRUCTIONS,
  chatQuestion,
  type ChatOutcome,
  type ChatTurn,
  guardTools,
  listClientTools,
  type MaskOptions,
  maskText,
} from '@peregrine/ai';
import type { LoadedConfig } from '@peregrine/config';
import {
  addAnswer,
  addQuestion,
  type ChatConversation,
  type ChatMessage,
  type ChatToolUse,
  deleteOldConversations,
  type Executor,
  monthlyChatSpendUsd,
  projectAccess,
} from '@peregrine/db';
import { createPeregrineMcpServer } from '../mcp/peregrine-mcp.js';
import { secretValues } from '../runtime/secrets.js';
import { AI_PROVIDER, DATABASE, PEREGRINE_CONFIG } from '../runtime/tokens.js';

export interface Person {
  personId: string;
  name: string;
}

export interface Question {
  text: string;
  conversationId?: string | undefined;
  replaces?: number | undefined;
  project?: string | undefined;
  timeZone: string;
}

/** What the panel receives while an answer is written. */
export type ChatEvent =
  | { type: 'start'; conversation: ChatConversation; questionId: number }
  | { type: 'tool'; tool: string }
  | { type: 'text'; text: string }
  | { type: 'end'; status: ChatOutcome['stop']; messageId: number | null };

/** A question that cannot be answered now, with an HTTP status and a code for the panel. */
export class ChatUnavailable extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const DEFAULT_RETENTION_DAYS = 30;
const CLEANUP_INTERVAL_MS = 60 * 60_000;
/** Earlier messages sent along with a question, and their total length. */
const HISTORY_MESSAGES = 40;
const HISTORY_CHARACTERS = 100_000;

/**
 * Answers questions in the panel's chat with the read-only tools of Peregrine's own MCP
 * server, limited to the projects the person sees. Projects with `ai.enabled: false` are
 * left out, as their data must not reach the AI provider.
 */
@Injectable()
export class ChatService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Chat');
  private readonly mask: MaskOptions;
  /** People whose question is being answered; one at a time each. */
  private readonly answering = new Set<string>();
  private cleanup: NodeJS.Timeout | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Executor,
    @Inject(PEREGRINE_CONFIG) private readonly config: LoadedConfig,
    @Inject(AI_PROVIDER) private readonly provider: AiProvider | undefined,
  ) {
    this.mask = {
      secrets: secretValues(
        config.secrets.map((s) => s.name),
        process.env,
      ),
    };
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.deleteOld();
    this.cleanup = setInterval(() => void this.deleteOld(), CLEANUP_INTERVAL_MS);
    this.cleanup.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.cleanup);
  }

  get available(): boolean {
    return this.config.peregrine.ai?.chat !== undefined && this.provider?.chat !== undefined;
  }

  /** The projects a person can ask about. */
  async projectsFor(personId: string): Promise<{ id: string; name: string }[]> {
    const { projectIds } = await projectAccess(this.db, personId);
    return this.config.projects
      .filter((p) => p.project.ai.enabled && projectIds.includes(p.id))
      .map((p) => ({ id: p.id, name: p.project.name }));
  }

  /** Deletes conversations past their time, also after the chat was turned off. */
  async deleteOld(): Promise<void> {
    const days = this.config.peregrine.ai?.chat?.retentionDays ?? DEFAULT_RETENTION_DAYS;
    try {
      const deleted = await deleteOldConversations(this.db, days);
      if (deleted > 0) this.logger.log(`Deleted ${deleted} conversations older than ${days} days`);
    } catch (error) {
      this.logger.error(`Deleting old conversations failed: ${String(error)}`);
    }
  }

  /**
   * Stores the question, writes the answer through `send` and stores it, also when it was
   * stopped half-way. Throws ChatUnavailable before the first event if it cannot start.
   */
  async answer(
    person: Person,
    question: Question,
    signal: AbortSignal,
    send: (event: ChatEvent) => void,
  ): Promise<void> {
    const settings = this.config.peregrine.ai?.chat;
    const provider = this.provider;
    if (!settings || !provider?.chat) {
      throw new ChatUnavailable(404, 'chat_off', 'The chat is not set up on this installation.');
    }
    const projects = await this.projectsFor(person.personId);
    const project = projects.find((p) => p.id === question.project);
    if (question.project && !project) {
      throw new ChatUnavailable(400, 'unknown_project', 'The chat has no such project.');
    }
    // A question sent right after stopping an answer waits for that answer to be stored.
    for (let i = 0; i < 20 && this.answering.has(person.personId); i++) await setTimeout(100);
    if (this.answering.has(person.personId)) {
      throw new ChatUnavailable(409, 'busy', 'Your previous question is still being answered.');
    }
    this.answering.add(person.personId);
    try {
      const left = settings.monthlyUsd - (await monthlyChatSpendUsd(this.db));
      if (left <= 0) {
        this.logger.warn('Question refused: the monthly chat budget is spent');
        throw new ChatUnavailable(
          429,
          'budget_spent',
          'The chat has used up its budget for this month.',
        );
      }

      const { conversation, messages } = await addQuestion(this.db, {
        personId: person.personId,
        text: maskText(question.text, this.mask).text,
        ...(question.conversationId ? { conversationId: question.conversationId } : {}),
        ...(question.replaces ? { replaces: question.replaces } : {}),
      });
      const asked = messages.at(-1);
      if (!asked) throw new Error('the question was not stored');
      send({ type: 'start', conversation, questionId: asked.id });

      const used: ChatToolUse[] = [];
      let text = '';
      const toolset = await this.connectTools(
        person,
        projects.map((p) => p.id),
      );
      let outcome: ChatOutcome;
      try {
        outcome = await provider.chat({
          system: CHAT_INSTRUCTIONS,
          messages: [
            ...history(messages.slice(0, -1)),
            {
              role: 'user',
              text: chatQuestion(asked.text, {
                now: new Date(),
                timeZone: question.timeZone,
                personName: person.name,
                project,
              }),
            },
          ],
          tools: guardTools(
            toolset.tools.map((tool) => ({
              ...tool,
              run: (input) => {
                send({ type: 'tool', tool: tool.name });
                return tool.run(input);
              },
            })),
            {
              mask: this.mask,
              maxCalls: settings.maxToolCalls,
              onCall: ({ tool, input, ok }) => {
                used.push({ tool, input, ok });
              },
            },
          ),
          effort: settings.effort,
          maxCostUsd: Math.min(settings.perAnswerUsd, left),
          signal,
          onText: (piece) => {
            text += piece;
            send({ type: 'text', text: piece });
          },
        });
      } finally {
        await toolset.close();
      }

      const messageId = await addAnswer(this.db, {
        personId: person.personId,
        conversationId: conversation.id,
        text,
        status: outcome.stop,
        tools: used,
        model: outcome.model,
        usage: outcome.usage,
        costUsd: outcome.costUsd,
      });
      const summary = `Answer ${outcome.stop}, ${used.length} tool calls, $${outcome.costUsd.toFixed(4)}`;
      if (outcome.stop === 'failed') this.logger.error(`${summary}: ${outcome.detail ?? ''}`);
      else this.logger.log(summary);
      send({ type: 'end', status: outcome.stop, messageId: messageId ?? null });
    } finally {
      this.answering.delete(person.personId);
    }
  }

  /** Peregrine's own MCP tools, without the ones that change anything. */
  private async connectTools(person: Person, projectIds: string[]) {
    const server = createPeregrineMcpServer({
      db: this.db,
      config: this.config,
      person,
      mask: this.mask,
      projectIds,
      version: '0.1.0',
    });
    const client = new Client({ name: 'peregrine-chat', version: '0.1.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    await client.connect(clientSide);
    const { tools } = await listClientTools(client);
    return { tools, close: () => client.close() };
  }
}

/** The newest earlier messages that fit, starting with a question. */
function history(messages: ChatMessage[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  let characters = 0;
  for (const message of messages.slice(-HISTORY_MESSAGES).reverse()) {
    // An answer stopped before its first word has no text; the API refuses empty messages.
    if (!message.text.trim()) continue;
    characters += message.text.length;
    if (characters > HISTORY_CHARACTERS) break;
    turns.unshift({ role: message.role, text: message.text });
  }
  while (turns[0]?.role === 'assistant') turns.shift();
  return turns;
}
