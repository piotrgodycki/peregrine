import { type DynamicModule, Logger, Module } from '@nestjs/common';
import { createOsvClient } from '@peregrine/vulnerabilities';
import { aiProviderFor } from './ai/ai-provider.js';
import { ChatModule } from './chat/chat.module.js';
import { ConfigModule } from './config/config.module.js';
import type { Env } from './config/env.js';
import { HealthController } from './health/health.controller.js';
import { IncidentsModule } from './incidents/incidents.module.js';
import { jiraClientFor } from './jira/jira-client.js';
import { JiraWebhookModule } from './jira/jira-webhook.module.js';
import { IngestModule } from './ingest/ingest.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { McpModule } from './mcp/mcp.module.js';
import { OAuthModule } from './oauth/oauth.module.js';
import type { Runtime } from './runtime/prepare.js';
import {
  AI_PROVIDER,
  DATABASE,
  RUNTIME,
  JIRA_CLIENT,
  OSV_CLIENT,
  PEREGRINE_CONFIG,
} from './runtime/tokens.js';
import { VulnerabilitiesModule } from './vulnerabilities/vulnerabilities.module.js';

@Module({})
export class AppModule {
  static forRoot(env: Env, runtime: Runtime): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [
        ChatModule,
        ConfigModule.forRoot(env),
        IncidentsModule,
        IngestModule,
        InventoryModule,
        JiraWebhookModule,
        McpModule,
        OAuthModule,
        VulnerabilitiesModule,
      ],
      controllers: [HealthController],
      providers: [
        { provide: DATABASE, useValue: runtime.db },
        { provide: PEREGRINE_CONFIG, useValue: runtime.config },
        {
          provide: JIRA_CLIENT,
          useValue:
            runtime.jira ?? jiraClientFor(runtime.config, process.env, new Logger('Peregrine')),
        },
        {
          provide: AI_PROVIDER,
          useValue:
            runtime.ai ?? aiProviderFor(runtime.config, process.env, new Logger('Peregrine')),
        },
        { provide: RUNTIME, useValue: runtime },
        {
          provide: OSV_CLIENT,
          useValue: runtime.osv ?? createOsvClient({ baseUrl: env.OSV_API_URL }),
        },
      ],
      exports: [DATABASE, PEREGRINE_CONFIG, OSV_CLIENT, JIRA_CLIENT, AI_PROVIDER, RUNTIME],
    };
  }
}
