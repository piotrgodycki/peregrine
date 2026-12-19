import { fileURLToPath } from 'node:url';

/**
 * Tests import workspace packages straight from their TypeScript sources, so they
 * run without building those packages first.
 */
export const workspaceAliases = {
  '@peregrine/schema': fileURLToPath(new URL('./packages/schema/src/index.ts', import.meta.url)),
  '@peregrine/config': fileURLToPath(new URL('./packages/config/src/index.ts', import.meta.url)),
  '@peregrine/inventory': fileURLToPath(
    new URL('./packages/inventory/src/index.ts', import.meta.url),
  ),
  '@peregrine/db': fileURLToPath(new URL('./packages/db/src/index.ts', import.meta.url)),
  '@peregrine/simulator': fileURLToPath(
    new URL('./packages/simulator/src/index.ts', import.meta.url),
  ),
};
