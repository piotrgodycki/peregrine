/*
 * Where a sign-in may send its code. Anyone can register an app, so the return address is
 * what tells a known app from a page made to steal access.
 */

interface KnownApp {
  name: string;
  matches: (url: URL) => boolean;
}

const at = (address: string) => (url: URL) => url.href === address;

const KNOWN_APPS: KnownApp[] = [
  { name: 'Claude', matches: at('https://claude.ai/api/mcp/auth_callback') },
  {
    name: 'ChatGPT',
    matches: (url) =>
      url.origin === 'https://chatgpt.com' &&
      !url.search &&
      /^\/(connector_platform_oauth_redirect|connector\/oauth\/[\w-]+)$/.test(url.pathname),
  },
  {
    name: 'Visual Studio Code',
    matches: (url) =>
      at('https://vscode.dev/redirect')(url) || at('https://insiders.vscode.dev/redirect')(url),
  },
];

export interface RedirectTarget {
  /** The app's name for people, or its host when it was added in OAUTH_REDIRECT_URIS. */
  app: string;
  /** Host shown on the sign-in page. */
  host: string;
  /** Source for the page's form-action policy, which also covers the redirect. */
  formAction: string;
  /** The app is a program on the person's computer, such as Codex or Claude Code. */
  local: boolean;
}

/** The app behind a return address, or undefined when codes must not be sent there. */
export function redirectTarget(uri: string, extra: string[]): RedirectTarget | undefined {
  if (!URL.canParse(uri)) return undefined;
  const url = new URL(uri);
  if (url.username || url.password || url.hash) return undefined;

  const target = {
    host: url.host || url.protocol,
    // Schemes of desktop apps, such as cursor://, have no origin.
    formAction: url.origin === 'null' ? url.protocol : url.origin,
  };
  // These programs listen on a new port each time.
  if (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)) {
    return { ...target, app: 'A program on this computer', local: true };
  }
  const known = KNOWN_APPS.find((app) => app.matches(url));
  if (known) return { ...target, app: known.name, local: false };
  if (extra.includes(uri)) return { ...target, app: target.host, local: false };
  return undefined;
}
