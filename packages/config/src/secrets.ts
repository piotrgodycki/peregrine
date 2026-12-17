import type { ConfigIssue } from './issues.js';
import type { SourceFile } from './source-file.js';

const SECRET_IN_TEXT = /\$\{secret:([A-Z][A-Z0-9_]*)\}/g;

/** Keys whose values are credentials and must never be written in plain text. */
const SENSITIVE_KEY = /(token|secret|password|passwd|api[-_]?key|authorization|credential)/i;

export interface SecretUse {
  name: string;
  file: string;
  path: (string | number)[];
}

/** Finds every `${secret:NAME}` reference in a parsed file, including inside longer strings. */
export function collectSecrets(file: string, value: unknown): SecretUse[] {
  const uses: SecretUse[] = [];
  walk(value, [], (text, path) => {
    for (const match of text.matchAll(SECRET_IN_TEXT)) {
      if (match[1]) uses.push({ name: match[1], file, path });
    }
  });
  return uses;
}

/**
 * Flags values under credential-like keys (token, password, Authorization, …) that
 * hold a literal instead of a secret reference.
 */
export function findPlaintextCredentials(source: SourceFile, value: unknown): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  walk(value, [], (text, path) => {
    const key = path.at(-1);
    if (typeof key !== 'string' || !SENSITIVE_KEY.test(key)) return;
    if (text.trim() === '' || /\$\{secret:[A-Z][A-Z0-9_]*\}/.test(text)) return;
    issues.push(
      source.issueAt(
        path,
        `"${key}" looks like a credential; reference a secret with \${secret:NAME} instead of a literal value`,
      ),
    );
  });
  return issues;
}

function walk(
  value: unknown,
  path: (string | number)[],
  visit: (text: string, path: (string | number)[]) => void,
): void {
  if (typeof value === 'string') {
    visit(value, path);
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => {
      walk(item, [...path, index], visit);
    });
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) walk(item, [...path, key], visit);
  }
}
