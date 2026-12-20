import { describe, expect, it } from 'vitest';
import { adfFromText } from './adf.js';

describe('adfFromText', () => {
  it('turns blank-line blocks into paragraphs and other line breaks into hard breaks', () => {
    expect(adfFromText('Memory is high.\n\nSeverity: high\nRule: memory-high\n')).toEqual({
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Memory is high.' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Severity: high' },
            { type: 'hardBreak' },
            { type: 'text', text: 'Rule: memory-high' },
          ],
        },
      ],
    });
  });

  it('never writes an empty text node', () => {
    const doc = adfFromText('a\r\n\r\n\r\n\r\nb\n \nc');
    const texts = doc.content.flatMap((p) => p.content).filter((n) => n.type === 'text');
    expect(texts.every((n) => n.text !== '')).toBe(true);
    expect(doc.content).toHaveLength(2);
  });
});
