import { Module } from '@nestjs/common';
import { McpController } from './mcp.controller.js';

/** Peregrine's MCP server for Claude Code and other MCP clients. */
@Module({ controllers: [McpController] })
export class McpModule {}
