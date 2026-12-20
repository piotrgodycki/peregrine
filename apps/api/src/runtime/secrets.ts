import { secretName } from '@peregrine/schema';

/** The value of `${secret:NAME}` from the environment; other strings as they are. */
export function resolveSecret(
  value: string,
  env: Record<string, string | undefined>,
): string | undefined {
  const name = secretName(value);
  return name === undefined ? value : env[name];
}
