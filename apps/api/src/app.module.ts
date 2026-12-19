import { type DynamicModule, Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module.js';
import type { Env } from './config/env.js';
import { HealthController } from './health/health.controller.js';
import { IngestModule } from './ingest/ingest.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import type { Runtime } from './runtime/prepare.js';
import { DATABASE, PEREGRINE_CONFIG } from './runtime/tokens.js';

@Module({})
export class AppModule {
  static forRoot(env: Env, runtime: Runtime): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [ConfigModule.forRoot(env), IngestModule, InventoryModule],
      controllers: [HealthController],
      providers: [
        { provide: DATABASE, useValue: runtime.db },
        { provide: PEREGRINE_CONFIG, useValue: runtime.config },
      ],
      exports: [DATABASE, PEREGRINE_CONFIG],
    };
  }
}
