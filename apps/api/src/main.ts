import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createApp } from './bootstrap.js';
import { InvalidEnvironmentError, loadEnv } from './config/env.js';

try {
  const env = loadEnv(process.env);
  const app = await createApp(env);
  await app.listen(env.PORT, env.HOST);
  new Logger('Peregrine').log(`Listening on http://${env.HOST}:${env.PORT}`);
} catch (error) {
  if (error instanceof InvalidEnvironmentError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
