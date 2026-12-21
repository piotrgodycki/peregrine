import { describe, expect, it } from 'vitest';
import { chatEvents, panelPath } from './chat-stream';

describe('chatEvents', () => {
  it('reads events however the bytes are split', async () => {
    const bytes = new TextEncoder().encode(
      ':\n\ndata: {"type":"text","text":"zażółć"}\n\ndata: {"type":"tool","tool":"x"}\n\n',
    );
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        controller.close();
      },
    });
    const events = [];
    for await (const event of chatEvents(body)) events.push(event);
    expect(events).toEqual([
      { type: 'text', text: 'zażółć' },
      { type: 'tool', tool: 'x' },
    ]);
  });
});

describe('panelPath', () => {
  it('accepts incidents and projects of the panel only', () => {
    expect(panelPath('/incidents/12')).toBe('/incidents/12');
    expect(panelPath('/projects/shop-frontend')).toBe('/projects/shop-frontend');
    for (const href of [
      undefined,
      'https://evil.example/?d=1',
      '//evil.example/incidents/1',
      '/incidents/1?next=https://evil.example',
      'javascript:alert(1)',
      '/api/chat/answers',
    ]) {
      expect(panelPath(href)).toBeUndefined();
    }
  });
});
