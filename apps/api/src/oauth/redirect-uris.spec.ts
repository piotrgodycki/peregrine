import { describe, expect, it } from 'vitest';
import { redirectTarget } from './redirect-uris.js';

const appOf = (uri: string, extra: string[] = []) => redirectTarget(uri, extra)?.app;

describe('redirectTarget', () => {
  it('knows the addresses of the supported apps', () => {
    expect(appOf('https://claude.ai/api/mcp/auth_callback')).toBe('Claude');
    expect(appOf('https://chatgpt.com/connector_platform_oauth_redirect')).toBe('ChatGPT');
    expect(appOf('https://chatgpt.com/connector/oauth/abc_12-3')).toBe('ChatGPT');
    expect(appOf('https://vscode.dev/redirect')).toBe('Visual Studio Code');
    expect(redirectTarget('http://localhost:3118/callback', [])).toMatchObject({
      host: 'localhost:3118',
      local: true,
    });
    expect(redirectTarget('http://127.0.0.1:33418', [])?.local).toBe(true);
  });

  it.each([
    'not a url',
    'javascript:alert(1)',
    'https://evil.example/api/mcp/auth_callback',
    'https://claude.ai/other',
    'https://claude.ai/api/mcp/auth_callback?next=https://evil.example',
    'https://claude.ai@evil.example/api/mcp/auth_callback',
    'https://chatgpt.com/connector/oauth/a/b',
    'https://chatgpt.com/connector/oauth/a?next=x',
    'https://localhost.evil.example/callback',
    'http://user@localhost/callback',
    'http://192.168.0.1/callback',
  ])('refuses %s', (uri) => {
    expect(redirectTarget(uri, [])).toBeUndefined();
  });

  it('accepts addresses an administrator added, exactly', () => {
    const extra = ['https://ai.example.com/callback', 'cursor://mcp/callback'];
    expect(redirectTarget('https://ai.example.com/callback', extra)).toEqual({
      app: 'ai.example.com',
      host: 'ai.example.com',
      formAction: 'https://ai.example.com',
      local: false,
    });
    expect(redirectTarget('cursor://mcp/callback', extra)?.formAction).toBe('cursor:');
    expect(appOf('https://ai.example.com/callback/2', extra)).toBeUndefined();
  });
});
