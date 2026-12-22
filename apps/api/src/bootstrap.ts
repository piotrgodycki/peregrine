import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import type { Env } from './config/env.js';
import { MAX_FILE_BYTES } from './chat/chat-files.js';
import type { Runtime } from './runtime/prepare.js';

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'] as const;

export function logLevels(env: Env) {
  return LOG_LEVELS.slice(0, LOG_LEVELS.indexOf(env.LOG_LEVEL) + 1);
}

/** Creates the application without listening, so tests and `main` share one setup. */
export async function createApp(env: Env, runtime: Runtime): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.forRoot(env, runtime),
    new FastifyAdapter({ trustProxy: true, bodyLimit: env.INGEST_MAX_BODY_BYTES }),
    // Jira webhooks are verified against the exact bytes Jira signed.
    { logger: logLevels(env), rawBody: true },
  );
  // Files attached in the chat; the handler gets their bytes.
  app.useBodyParser('application/octet-stream', { bodyLimit: MAX_FILE_BYTES });
  app.enableShutdownHooks();
  return app;
}
