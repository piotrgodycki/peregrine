import { type MaskOptions, maskText } from '@peregrine/ai';
import type { ChatFileContent } from '@peregrine/db';

/** Longest upload, in bytes. Also keeps an image under the AI provider's limit. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_FILES_PER_QUESTION = 5;
const MAX_TEXT_CHARACTERS = 200_000;
const MAX_NAME_LENGTH = 200;

/** A file the chat cannot take, with a code for the panel. */
export class UnsupportedFile extends Error {
  constructor(
    readonly code: 'empty_file' | 'file_type' | 'text_too_long' | 'pdf_locked',
    message: string,
  ) {
    super(message);
  }
}

/**
 * Tells an image, a PDF or text from the content, whatever the name says, and masks text.
 * Images and PDFs cannot be masked.
 */
export function readFile(
  name: string,
  data: Buffer,
  mask: MaskOptions,
): Omit<ChatFileContent, 'id' | 'size'> {
  if (data.length === 0) throw new UnsupportedFile('empty_file', 'The file is empty.');
  const file = { name: maskText(cleanName(name), mask).text, data };

  const image = imageType(data);
  if (image) return { ...file, kind: 'image', mediaType: image };
  if (data.subarray(0, 1024).includes('%PDF-')) {
    if (data.includes('/Encrypt')) {
      throw new UnsupportedFile('pdf_locked', 'The PDF is protected with a password.');
    }
    return { ...file, kind: 'pdf', mediaType: 'application/pdf' };
  }

  const text = decodeText(data);
  if (text === undefined) {
    throw new UnsupportedFile('file_type', 'Attach images, PDFs and UTF-8 text files only.');
  }
  if (text.length > MAX_TEXT_CHARACTERS) {
    throw new UnsupportedFile(
      'text_too_long',
      `Text files can have at most ${MAX_TEXT_CHARACTERS} characters.`,
    );
  }
  return {
    ...file,
    kind: 'text',
    mediaType: 'text/plain',
    data: Buffer.from(maskText(text, mask).text),
  };
}

function cleanName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = name.replace(/[\u0000-\u001f\u007f/\\]+/g, ' ').trim();
  return clean.slice(0, MAX_NAME_LENGTH) || 'file';
}

function imageType(data: Buffer): string | undefined {
  const starts = (...bytes: number[]) => data.subarray(0, bytes.length).equals(Buffer.from(bytes));
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  const head = data.toString('latin1', 0, 12);
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif';
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return 'image/webp';
  return undefined;
}

function decodeText(data: Buffer): string | undefined {
  if (data.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return undefined;
  }
}
