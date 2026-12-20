import { fileURLToPath } from 'node:url';

/**
 * Tests import workspace packages straight from their TypeScript sources, so they
 * run without building those packages first.
 */
export const workspaceAliases = {
  '@peregrine/ai': fileURLToPath(new URL('./packages/ai/src/index.ts', import.meta.url)),
  '@peregrine/schema': fileURLToPath(new URL('./packages/schema/src/index.ts', import.meta.url)),
  '@peregrine/config': fileURLToPath(new URL('./packages/config/src/index.ts', import.meta.url)),
  '@peregrine/inventory': fileURLToPath(
    new URL('./packages/inventory/src/index.ts', import.meta.url),
  ),
  '@peregrine/vulnerabilities': fileURLToPath(
    new URL('./packages/vulnerabilities/src/index.ts', import.meta.url),
  ),
  '@peregrine/notifications': fileURLToPath(
    new URL('./packages/notifications/src/index.ts', import.meta.url),
  ),
  '@peregrine/jira': fileURLToPath(new URL('./packages/jira/src/index.ts', import.meta.url)),
  '@peregrine/rules': fileURLToPath(new URL('./packages/rules/src/index.ts', import.meta.url)),
  '@peregrine/db': fileURLToPath(new URL('./packages/db/src/index.ts', import.meta.url)),
  '@peregrine/simulator': fileURLToPath(
    new URL('./packages/simulator/src/index.ts', import.meta.url),
  ),
};

/**
 * Tests on PGlite start a Postgres in WebAssembly and run every migration; with all
 * packages testing in parallel that can take longer than Vitest's 5 s default.
 */
export const databaseTestTimeouts = { testTimeout: 30_000, hookTimeout: 30_000 };
