/** The MCP server's address, exactly as people enter it in their AI app. */
export function mcpUrl(publicUrl: string): string {
  return `${publicUrl}/mcp`;
}

/** Where an app that is not signed in yet learns how to sign in. */
export function resourceMetadataUrl(publicUrl: string): string {
  return `${publicUrl}/.well-known/oauth-protected-resource/mcp`;
}
