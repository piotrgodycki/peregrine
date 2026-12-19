import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
import { databaseTestTimeouts, workspaceAliases } from '../../vitest.shared.js';

export default defineConfig({
  // SWC emits decorator metadata, which NestJS dependency injection relies on.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: {
    alias: workspaceAliases,
  },
  test: {
    ...databaseTestTimeouts,
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
  },
});
