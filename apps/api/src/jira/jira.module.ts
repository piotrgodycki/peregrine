import { Module } from '@nestjs/common';
import { JiraDispatcher } from './jira-dispatcher.js';

/** Keeps the Jira issues of incidents up to date. */
@Module({ providers: [JiraDispatcher], exports: [JiraDispatcher] })
export class JiraModule {}
