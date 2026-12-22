import { describe, expect, it } from 'vitest';
import { createClaudeProvider } from './claude.js';
import type { AiTool, ChatAttachment, ChatRequest } from './provider.js';

type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };
interface Reply {
  content: Block[];
  stop_reason: string;
  /** Leaves the stream open after the content, like a model that is still writing. */
  hangs?: boolean;
}

/** The server-sent events of one streamed reply. */
function events(reply: Reply): string[] {
  const usage = { input_tokens: 10_000, output_tokens: 1 };
  const list: { type: string; [key: string]: unknown }[] = [
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    },
  ];
  reply.content.forEach((block, index) => {
    if (block.type === 'text') {
      list.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      for (const text of block.text.match(/.{1,8}/gs) ?? []) {
        list.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
      }
    } else {
      list.push({ type: 'content_block_start', index, content_block: { ...block, input: {} } });
      list.push({
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
      });
    }
    if (!reply.hangs) list.push({ type: 'content_block_stop', index });
  });
  if (!reply.hangs) {
    list.push({
      type: 'message_delta',
      delta: { stop_reason: reply.stop_reason, stop_sequence: null },
      usage: { output_tokens: 1_000 },
    });
    list.push({ type: 'message_stop' });
  }
  return list.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

function fakeClaude(replies: Reply[], tokens: number) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url.includes('/count_tokens')) return Response.json({ input_tokens: tokens });
    bodies.push((await request.json()) as Record<string, unknown>);
    const reply = replies[bodies.length - 1];
    if (!reply) {
      return Response.json(
        { type: 'error', error: { type: 'invalid_request_error', message: 'no reply left' } },
        { status: 400 },
      );
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events(reply)) controller.enqueue(new TextEncoder().encode(event));
        if (reply.hangs) {
          init?.signal?.addEventListener('abort', () => {
            controller.error(new DOMException('aborted', 'AbortError'));
          });
        } else controller.close();
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { bodies, fetch };
}

async function chat(replies: Reply[], overrides: Partial<ChatRequest> = {}, tokens = 1_000) {
  const claude = fakeClaude(replies, tokens);
  const calls: Record<string, unknown>[] = [];
  const tool: AiTool = {
    name: 'list_incidents',
    description: 'Incidents',
    inputSchema: { type: 'object', properties: { project: { type: 'string' } } },
    run: (input) => {
      calls.push(input);
      return Promise.resolve('[{"id":7}]');
    },
  };
  const provider = createClaudeProvider({
    apiKey: 'test-key',
    model: 'claude-opus-5-5',
    effort: 'medium',
    baseURL: 'http://claude.test',
    fetch: claude.fetch,
  });
  let text = '';
  const outcome = await provider.chat?.({
    system: 'Answer.',
    messages: [{ role: 'user', text: 'What is open?' }],
    tools: [tool],
    effort: 'low',
    maxCostUsd: 1,
    signal: new AbortController().signal,
    onText: (piece) => {
      text += piece;
    },
    ...overrides,
  });
  return { outcome, text: () => text, calls, bodies: claude.bodies };
}

const useTool = (text?: string): Reply => ({
  content: [
    ...(text ? [{ type: 'text' as const, text }] : []),
    { type: 'tool_use', id: 'toolu_1', name: 'list_incidents', input: { project: 'shop' } },
  ],
  stop_reason: 'tool_use',
});
const say = (text: string, stop_reason = 'end_turn'): Reply => ({
  content: [{ type: 'text', text }],
  stop_reason,
});

describe('Claude chat', () => {
  it('writes the answer piece by piece after using a tool, with the cost', async () => {
    const { outcome, text, calls, bodies } = await chat([
      useTool('Let me check.'),
      say('One incident is open.'),
    ]);

    expect(outcome).toMatchObject({ stop: 'done', model: 'claude-opus-5-5' });
    expect(text()).toBe('Let me check.\n\nOne incident is open.');
    expect(calls).toEqual([{ project: 'shop' }]);
    // 20k × $4/M + 2k × $20/M
    expect(outcome?.costUsd).toBeCloseTo(0.12, 6);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({
      stream: true,
      output_config: { effort: 'low' },
      fallbacks: 'default',
    });
    expect(bodies[0]).not.toHaveProperty('thread');
  });

  const files: ChatAttachment[] = [
    { name: 'error.png', kind: 'image', mediaType: 'image/png', data: Buffer.from('png') },
    { name: 'spec.pdf', kind: 'pdf', mediaType: 'application/pdf', data: Buffer.from('pdf') },
    { name: 'app.log', kind: 'text', mediaType: 'text/plain', data: Buffer.from('żółć') },
  ];

  it('sends attachments with their names before the question', async () => {
    const { outcome, bodies } = await chat([say('I see.')], {
      messages: [{ role: 'user', text: 'What is it?', files }],
    });
    expect(outcome?.stop).toBe('done');
    expect(bodies[0]?.messages).toMatchObject([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Attached image: error.png' },
          { type: 'image', source: { media_type: 'image/png', data: 'cG5n' } },
          { type: 'document', title: 'spec.pdf', source: { type: 'base64', data: 'cGRm' } },
          { type: 'document', title: 'app.log', source: { type: 'text', data: 'żółć' } },
          { type: 'text', text: 'What is it?' },
        ],
      },
    ]);
  });

  it('does not send attachments that would use up the cost limit', async () => {
    // 250k tokens × $5/M (a cache write) is more than $1.
    const { outcome, bodies } = await chat(
      [say('Never sent.')],
      { messages: [{ role: 'user', text: 'Summarise', files }] },
      250_000,
    );
    expect(outcome).toMatchObject({ stop: 'budget', costUsd: 0 });
    expect(bodies).toEqual([]);
  });

  it('stops at the cost limit without running the next tool', async () => {
    const { outcome, calls } = await chat([useTool()], { maxCostUsd: 0.01 });
    expect(outcome?.stop).toBe('budget');
    expect(calls).toEqual([]);
  });

  it.each([
    ['max_tokens', 'length'],
    ['refusal', 'refusal'],
  ])('ends on %s', async (reason, stop) => {
    expect((await chat([say('Half', reason)])).outcome?.stop).toBe(stop);
  });

  it('reports a failure of the API instead of throwing', async () => {
    const { outcome } = await chat([]);
    expect(outcome?.stop).toBe('failed');
    expect(outcome?.detail).toContain('no reply left');
  });

  it('counts what was written before the person stopped it', async () => {
    const stop = new AbortController();
    let text = '';
    const { outcome } = await chat([{ ...say('A long answer that goes on'), hangs: true }], {
      signal: stop.signal,
      onText: (piece) => {
        text += piece;
        if (text.length > 20) stop.abort();
      },
    });
    expect(outcome?.stop).toBe('stopped');
    expect(outcome?.usage.inputTokens).toBe(10_000);
    expect(outcome?.usage.outputTokens).toBeGreaterThan(5);
  });
});
