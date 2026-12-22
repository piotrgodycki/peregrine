import type { NextRequest } from 'next/server';
import { chatRequest } from '../../../../lib/chat-api';

/** Only what the chat page needs; anything else never reaches the central service. */
const ROUTES = [
  { method: 'POST', path: /^answers$/ },
  { method: 'POST', path: /^files$/ },
  { method: 'GET', path: /^files\/[0-9a-f-]{36}$/ },
  { method: 'PATCH', path: /^conversations\/[0-9a-f-]{36}$/ },
  { method: 'DELETE', path: /^conversations\/[0-9a-f-]{36}$/ },
];

async function forward(
  request: NextRequest,
  { params }: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  const path = ((await params).path ?? []).join('/');
  if (!ROUTES.some((r) => r.method === request.method && r.path.test(path))) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  // The session cookie is SameSite=Lax; this also refuses other sites on the same domain.
  if ((request.headers.get('sec-fetch-site') ?? 'same-origin') !== 'same-origin') {
    return Response.json({ error: 'cross_site' }, { status: 403 });
  }
  const uploads = path === 'files';
  const name = request.nextUrl.searchParams.get('name') ?? '';
  let upstream: Response;
  try {
    upstream = await chatRequest(uploads ? `/files?name=${encodeURIComponent(name)}` : `/${path}`, {
      method: request.method,
      ...(request.method === 'GET'
        ? {}
        : uploads
          ? { body: await request.arrayBuffer(), contentType: 'application/octet-stream' }
          : { body: (await request.text()) || '{}' }),
      // Closing the page or pressing Stop ends the answer in the central service too.
      signal: request.signal,
    });
  } catch {
    return Response.json({ error: 'unreachable' }, { status: 502 });
  }
  const disposition = upstream.headers.get('content-disposition');
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'content-type': upstream.headers.get('content-type') ?? 'application/json',
      // Compression would hold the answer back until it is complete.
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
      ...(disposition ? { 'content-disposition': disposition } : {}),
    },
  });
}

export { forward as DELETE, forward as GET, forward as PATCH, forward as POST };
