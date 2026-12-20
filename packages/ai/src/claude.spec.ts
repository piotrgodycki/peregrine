import { describe, expect, it } from 'vitest';
import type { IncidentAnalysis } from './analysis.js';
import { analyzeIncident } from './analyze.js';
import { createClaudeProvider } from './claude.js';
import type { IncidentFacts, ProjectKnowledge } from './prompt.js';
import type { AiTool } from './provider.js';
import type { ToolCallRecord } from './tools.js';

const ANALYSIS: IncidentAnalysis = {
  summary: 'The checkout worker crashed because the payment API rejected its credentials.',
  probableCause: 'An expired API credential for the payment provider.',
  priority: 'P1',
  priorityReason: 'Orders are not being processed.',
  nextSteps: ['Rotate the payment API credential.'],
  relatedLogs: ['payment-401'],
  confidence: 'medium',
};

type Reply = { content: unknown[]; stop_reason: string; usage?: Record<string, number> };

/** A stand-in for the Messages API that answers with the given replies in turn. */
function fakeClaude(replies: Reply[]) {
  const bodies: string[] = [];
  const headers: Headers[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    bodies.push(await request.text());
    headers.push(request.headers);
    const reply = replies[Math.min(bodies.length - 1, replies.length - 1)] ?? replies[0];
    return new Response(
      JSON.stringify({
        id: `msg_${bodies.length}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        stop_sequence: null,
        ...reply,
        usage: {
          input_tokens: 10_000,
          output_tokens: 1_000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          ...reply?.usage,
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json', 'request-id': 'req_1' } },
    );
  };
  return { bodies, headers, fetch };
}

const SECRET = 'sk_live_51Hx9SECRETVALUEabc';

const project: ProjectKnowledge = {
  id: 'shop-frontend',
  name: 'Shop frontend',
  stack: ['node', 'nextjs'],
  context: `Payments go through the provider. Ops contact: ops-lead@example.com. Key: ${SECRET}`,
  skills: [
    { name: 'debug-checkout', description: 'Debug the checkout.', body: 'Check the worker logs.' },
  ],
};

const incident: IncidentFacts = {
  id: 7,
  ruleId: 'checkout-queue-stopped',
  ruleType: 'process',
  severity: 'critical',
  status: 'open',
  title: 'checkout-worker is failed on web-2',
  serverId: 'web-2',
  openedAt: new Date('2026-12-20T10:00:00Z'),
  lastSeenAt: new Date('2026-12-20T10:05:00Z'),
  occurrences: 5,
  reopenCount: 0,
  details: { process: 'checkout-worker', status: 'failed', customer: 'jan@example.com' },
  timeline: [{ type: 'opened', occurredAt: new Date('2026-12-20T10:00:00Z'), details: {} }],
};

const logs = [
  {
    source: 'checkout-worker',
    level: 'error' as const,
    fingerprint: 'payment-401',
    message: `401 from payments with key ${SECRET} for card 4111 1111 1111 1111`,
    count: 12,
    firstSeenAt: '2026-12-20T09:59:00Z',
    lastSeenAt: '2026-12-20T10:05:00Z',
    servers: ['web-2'],
  },
];

const sentryTool: AiTool = {
  name: 'sentry__get_issue',
  description: '[sentry] Get an issue',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  run: () => Promise.resolve(`Issue PAY-1: Unauthorized, token ${SECRET}, user anna@example.com`),
};

function provider(fetch: typeof globalThis.fetch, overrides = {}) {
  return createClaudeProvider({
    apiKey: 'test-key',
    model: 'claude-opus-5-5',
    effort: 'medium',
    baseURL: 'http://claude.test',
    fetch,
    ...overrides,
  });
}

async function run(replies: Reply[], maxCostUsd = 1) {
  const claude = fakeClaude(replies);
  const calls: ToolCallRecord[] = [];
  const result = await analyzeIncident({
    provider: provider(claude.fetch),
    project,
    incident,
    logs,
    tools: [sentryTool],
    mask: { secrets: { PAYMENT_KEY: SECRET } },
    maxToolCalls: 5,
    maxCostUsd,
    onToolCall: (call) => {
      calls.push(call);
    },
  });
  return { result, calls, ...claude };
}

const toolUse: Reply = {
  content: [{ type: 'tool_use', id: 'toolu_1', name: 'sentry__get_issue', input: { id: 'PAY-1' } }],
  stop_reason: 'tool_use',
};
const answer: Reply = {
  content: [{ type: 'text', text: JSON.stringify(ANALYSIS) }],
  stop_reason: 'end_turn',
};

describe('Claude analysis', () => {
  it('returns the analysis after the model used a project tool, with the cost', async () => {
    const { result, calls, bodies } = await run([toolUse, answer]);

    expect(result).toMatchObject({ stop: 'done', analysis: ANALYSIS, model: 'claude-opus-5-5' });
    expect(result.usage).toEqual({
      inputTokens: 20_000,
      outputTokens: 2_000,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    });
    // 20k × $4/M + 2k × $20/M
    expect(result.costUsd).toBeCloseTo(0.12, 6);
    expect(calls).toMatchObject([{ tool: 'sentry__get_issue', input: { id: 'PAY-1' }, ok: true }]);
    expect(bodies).toHaveLength(2);
  });

  it('sends no secret and no personal data to Claude, tool results included', async () => {
    const { bodies, headers } = await run([toolUse, answer]);
    const sent = bodies.join('\n');

    for (const leak of [
      SECRET,
      'ops-lead@example.com',
      'jan@example.com',
      'anna@example.com',
      '4111 1111',
    ]) {
      expect(sent).not.toContain(leak);
    }
    expect(sent).toContain('[secret:PAYMENT_KEY]');
    expect(sent).toContain('[email]');
    expect(sent).toContain('[card]');
    const auth = headers[0]?.get('x-api-key') ?? headers[0]?.get('authorization');
    expect(auth).toMatch(/^(Bearer )?test-key$/);
  });

  it('asks for the analysis format, the configured effort and a cached system prompt', async () => {
    const { bodies } = await run([answer]);
    const request = JSON.parse(bodies[0] ?? '{}') as Record<string, unknown>;

    expect(request).toMatchObject({
      model: 'claude-opus-5-5',
      output_config: { effort: 'medium', format: { type: 'json_schema' } },
      fallbacks: 'default',
      system: [{ type: 'text', cache_control: { type: 'ephemeral' } }],
    });
    const system = request.system as { text: string }[];
    expect(system[0]?.text).toContain('<skill name="debug-checkout">');
    expect(request).not.toHaveProperty('thread');
  });

  it('stops when the cost limit is reached before the model finishes', async () => {
    const { result, bodies } = await run([toolUse, toolUse, answer], 0.05);

    expect(result).toMatchObject({ stop: 'budget' });
    expect(result.analysis).toBeUndefined();
    expect(bodies).toHaveLength(1);
  });

  it('reports a refusal', async () => {
    const { result } = await run([
      { content: [], stop_reason: 'refusal', usage: { output_tokens: 0 } },
    ]);
    expect(result.stop).toBe('refusal');
  });

  it('reports an answer that is not an analysis', async () => {
    const { result } = await run([
      { content: [{ type: 'text', text: '{"summary": "half"}' }], stop_reason: 'end_turn' },
    ]);
    expect(result.stop).toBe('invalid-output');
  });

  it('needs prices for a model outside the built-in list', () => {
    const { fetch } = fakeClaude([answer]);
    expect(() => provider(fetch, { model: 'claude-experimental' })).toThrow(
      'no pricing for claude-experimental',
    );
    expect(() =>
      provider(fetch, { model: 'claude-experimental', pricing: { input: 1, output: 2 } }),
    ).not.toThrow();
  });
});
