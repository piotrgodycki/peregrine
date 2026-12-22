import type { ChatFile } from './chat-api';

export const MAX_FILES = 5;
const MAX_BYTES = 5 * 1024 * 1024;
/** Larger images are scaled down by the AI model anyway. */
const MAX_IMAGE_EDGE = 2576;

const FAILURES: Record<string, string> = {
  empty_file: 'is empty',
  file_type: 'is not an image, a PDF or a UTF-8 text file',
  text_too_long: 'is too long: cut it to the part that matters, at most 200,000 characters',
  pdf_locked: 'is protected with a password',
  invalid_token: 'was not added, because you are signed out',
};

/** Uploads a file for the next question. Throws an Error to show to the person. */
export async function uploadFile(file: File): Promise<ChatFile> {
  const body = file.type.startsWith('image/') ? await fitImage(file) : file;
  if (body.size > MAX_BYTES) throw new Error(`${file.name} is larger than 5 MB.`);
  const response = await fetch(`/api/chat/files?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body,
  }).catch(() => undefined);
  if (response?.ok) return (await response.json()) as ChatFile;
  const { error } = ((await response?.json().catch(() => undefined)) ?? {}) as { error?: string };
  throw new Error(`${file.name} ${FAILURES[error ?? ''] ?? 'was not added. Try again'}.`);
}

/** The image as it is, or smaller when the AI model could not take it. */
async function fitImage(file: File): Promise<Blob> {
  // Drawings in SVG are text to the chat.
  if (file.type === 'image/svg+xml') return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`${file.name} is not an image this browser can open.`);
  }
  try {
    const known = /^image\/(png|jpeg|gif|webp)$/.test(file.type);
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
    if (known && scale === 1 && file.size <= MAX_BYTES) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) return file;
    // JPEG has no transparency.
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const smaller = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', 0.9);
    });
    return smaller ?? file;
  } finally {
    bitmap.close();
  }
}

export function formatSize(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
