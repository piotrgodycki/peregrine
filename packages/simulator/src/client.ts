import type { ReadingV1Input } from '@peregrine/schema';

export interface SendOptions {
  url: string;
  token: string;
  /** Attempts for network errors and 5xx responses; the same readingId is resent. */
  attempts?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export type SendResult =
  | { ok: true; status: number; body: { status: 'accepted' | 'duplicate'; warnings?: string[] } }
  | { ok: false; status?: number; error: string; retryable: boolean };

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Sends one reading the way the Go agent will: bearer token, retries with backoff on
 * network errors, 5xx and 429 (honouring Retry-After), and no retry for 4xx, which needs
 * a fix in the agent or its configuration.
 */
export async function sendReading(
  reading: ReadingV1Input,
  options: SendOptions,
): Promise<SendResult> {
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const attempts = options.attempts ?? 3;
  const endpoint = new URL('/v1/ingest', options.url);
  let last: SendResult = { ok: false, error: 'not sent', retryable: true };

  for (let attempt = 1; attempt <= attempts; attempt++) {
    let response: Response;
    try {
      response = await doFetch(endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${options.token}`,
          'content-type': 'application/json',
          'user-agent': `${reading.agent.name}/${reading.agent.version}`,
        },
        body: JSON.stringify(reading),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      last = {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        retryable: true,
      };
      if (attempt < attempts) await sleep(1000 * 2 ** (attempt - 1));
      continue;
    }

    const text = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    if (response.ok) {
      return {
        ok: true,
        status: response.status,
        body: body as Extract<SendResult, { ok: true }>['body'],
      };
    }

    const message =
      typeof body === 'object' && body !== null && 'message' in body
        ? JSON.stringify(body, null, 2)
        : text || response.statusText;
    const retryable = response.status === 429 || response.status >= 500;
    last = { ok: false, status: response.status, error: message, retryable };
    if (!retryable || attempt === attempts) break;
    const retryAfter = Number(response.headers.get('retry-after'));
    await sleep(
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** (attempt - 1),
    );
  }
  return last;
}
