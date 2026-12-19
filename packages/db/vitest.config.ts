import { defineConfig } from 'vitest/config';
import { databaseTestTimeouts, workspaceAliases } from '../../vitest.shared.js';

export default defineConfig({
  resolve: {
    alias: workspaceAliases,
  },
  test: {
    ...databaseTestTimeouts,
    include: ['src/**/*.spec.ts'],
  },
});
