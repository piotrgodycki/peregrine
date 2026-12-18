import 'reflect-metadata';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { createApp, logLevels } from './bootstrap.js';
import { InvalidEnvironmentError, loadEnv } from './config/env.js';
import { InvalidConfigurationError, prepareRuntime } from './runtime/prepare.js';

try {
  const env = loadEnv(process.env);
  const logger = new ConsoleLogger('Peregrine', { logLevels: logLevels(env) });
  const runtime = await prepareRuntime(env, logger);

  const app = await createApp(env, runtime);
  app.useLogger(logger);
  process.once('beforeExit', () => void runtime.connection.close());
  await app.listen(env.PORT, env.HOST);
  new Logger('Peregrine').log(`Listening on http://${env.HOST}:${env.PORT}`);
} catch (error) {
  if (error instanceof InvalidEnvironmentError || error instanceof InvalidConfigurationError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
