import { Module } from '@nestjs/common';
import { AiDispatcher } from './ai-dispatcher.js';

/** AI analysis of incidents. */
@Module({ providers: [AiDispatcher], exports: [AiDispatcher] })
export class AiModule {}
