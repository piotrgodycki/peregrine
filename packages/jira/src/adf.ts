/*
 * Atlassian Document Format, which REST API v3 needs for descriptions and comments.
 * Only what plain text needs: paragraphs and line breaks.
 */

export interface AdfText {
  type: 'text';
  text: string;
}

export interface AdfHardBreak {
  type: 'hardBreak';
}

export interface AdfParagraph {
  type: 'paragraph';
  content: (AdfText | AdfHardBreak)[];
}

export interface AdfDocument {
  type: 'doc';
  version: 1;
  content: AdfParagraph[];
}

/** Blank lines separate paragraphs; other line breaks stay line breaks. */
export function adfFromText(text: string): AdfDocument {
  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.replace(/^\n+|\n+$/g, ''))
    .filter((block) => block.trim() !== '');

  return {
    type: 'doc',
    version: 1,
    content: paragraphs.map((block) => ({
      type: 'paragraph',
      content: block.split('\n').flatMap((line, i): (AdfText | AdfHardBreak)[] => {
        // ADF refuses empty text nodes.
        const text: AdfText[] = line === '' ? [] : [{ type: 'text', text: line }];
        return i === 0 ? text : [{ type: 'hardBreak' }, ...text];
      }),
    })),
  };
}
