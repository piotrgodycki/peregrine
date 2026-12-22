import { Module } from '@nestjs/common';
import { OAuthController } from './oauth.controller.js';

/** Signing in to the MCP server from Claude, ChatGPT and other AI apps. */
@Module({ controllers: [OAuthController] })
export class OAuthModule {}
