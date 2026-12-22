import { createHash } from 'node:crypto';
import type { RedirectTarget } from './redirect-uris.js';

const STYLE = `
:root { --bg: #f6f5f1; --surface: #fff; --ink: #1d1f22; --muted: #646a73; --line: #e2e0da; --accent: #1f5f8b; --error: #b3261e; color-scheme: light; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #16181b; --surface: #1f2226; --ink: #eceae4; --muted: #a2a8b0; --line: #363a40; --accent: #2f79ad; --error: #f2a29c; color-scheme: dark; }
}
* { box-sizing: border-box; }
body { margin: 0; padding: 1rem; background: var(--bg); color: var(--ink); font: 15px/1.5 system-ui, -apple-system, 'Segoe UI', sans-serif; }
main { max-width: 27rem; margin: 3rem auto; padding: 2rem; background: var(--surface); border: 1px solid var(--line); }
h1 { margin: 0 0 1rem; font-size: 1.35rem; line-height: 1.3; }
p, ul { margin: 0 0 1rem; }
ul { padding-left: 1.2rem; }
form { display: grid; gap: 0.5rem; }
label { font-weight: 600; }
input { font: inherit; width: 100%; padding: 0.5rem 0.65rem; border: 1px solid var(--line); border-radius: 4px; background: var(--bg); color: var(--ink); }
button { font: inherit; padding: 0.6rem 1rem; border: 0; border-radius: 4px; background: var(--accent); color: #fff; cursor: pointer; }
a { color: inherit; text-align: center; padding: 0.4rem; }
.muted { color: var(--muted); }
.error { color: var(--error); }
`;
const STYLE_HASH = createHash('sha256').update(STYLE).digest('base64');

export interface AuthorizePage {
  target: RedirectTarget;
  /** The request's parameters, posted back with the form. */
  fields: Record<string, string>;
  cancelUrl: string;
  /** The person token of the last attempt was not valid. */
  invalidToken: boolean;
}

/** The page where a person allows an AI app to use Peregrine as them. */
export function authorizePage({ target, fields, cancelUrl, invalidToken }: AuthorizePage): string {
  const hidden = Object.entries(fields)
    .map(([name, value]) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`)
    .join('\n');
  const warning = target.local
    ? 'Continue only if you just started connecting an app on this computer, such as Codex, Copilot or Claude Code.'
    : `Continue only if you just started connecting ${target.app}.`;
  return page(
    'Connect to Peregrine',
    `<h1>${escape(target.app)} wants to connect to Peregrine</h1>
<p>After you allow it, it can:</p>
<ul>
<li>read the projects you see, with their incidents, logs, inventory and vulnerabilities,</li>
<li>acknowledge incidents in your name.</li>
</ul>
<p class="muted">You will return to <strong>${escape(target.host)}</strong>. ${escape(warning)}</p>
${invalidToken ? '<p class="error" role="alert">That token is not valid. It may have been revoked.</p>' : ''}
<form method="post" action="/oauth/authorize">
${hidden}
<label for="person_token">Your person token</label>
<input id="person_token" name="person_token" type="password" autocomplete="off" placeholder="pgp_…" required autofocus>
<p class="muted">The same token you sign in to the web panel with. The app does not get to see it.</p>
<button type="submit">Allow</button>
<a href="${escape(cancelUrl)}">Cancel</a>
</form>`,
  );
}

/** Shown when the request cannot be answered to the app, because its address is not trusted. */
export function errorPage(message: string): string {
  return page('Cannot connect', `<h1>This app cannot connect</h1>\n<p>${escape(message)}</p>`);
}

/** Nothing but the page's own style and form, and no framing by other sites. */
export function contentSecurityPolicy(formAction?: string): string {
  return [
    "default-src 'none'",
    `style-src 'sha256-${STYLE_HASH}'`,
    `form-action 'self'${formAction ? ` ${formAction}` : ''}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; ');
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

function escape(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
