import { secretName } from '@peregrine/schema';

/** The value of `${secret:NAME}` from the environment; other strings as they are. */
export function resolveSecret(
  value: string,
  env: Record<string, string | undefined>,
): string | undefined {
  const name = secretName(value);
  return name === undefined ? value : env[name];
}

/**
 * Replaces every `${secret:NAME}` inside a longer string, such as `Bearer ${secret:X}`.
 * Undefined when one of them is not set.
 */
export function resolveSecretsIn(
  text: string,
  env: Record<string, string | undefined>,
): string | undefined {
  const names = [...text.matchAll(/\$\{secret:([A-Z][A-Z0-9_]*)\}/g)].map((m) => m[1] ?? '');
  if (names.some((name) => env[name] === undefined)) return undefined;
  return text.replace(/\$\{secret:([A-Z][A-Z0-9_]*)\}/g, (_match, name: string) => env[name] ?? '');
}

/** Values of every secret the configuration references, by name, to keep them from the AI. */
export function secretValues(
  names: Iterable<string>,
  env: Record<string, string | undefined>,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of names) {
    const value = env[name];
    if (value) values[name] = value;
  }
  return values;
}
