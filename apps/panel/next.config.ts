import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // A self-contained server in .next/standalone for the Docker image.
  output: 'standalone',
  // The monorepo root, so the standalone output includes the workspace packages.
  outputFileTracingRoot: new URL('../..', import.meta.url).pathname,
  poweredByHeader: false,
  typedRoutes: true,
};

export default nextConfig;
