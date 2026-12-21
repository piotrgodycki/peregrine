# syntax=docker/dockerfile:1

FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/panel/package.json apps/panel/
COPY packages/schema/package.json packages/schema/
COPY packages/cli/package.json packages/cli/
COPY packages/config/package.json packages/config/
COPY packages/db/package.json packages/db/
COPY packages/inventory/package.json packages/inventory/
COPY packages/vulnerabilities/package.json packages/vulnerabilities/
COPY packages/notifications/package.json packages/notifications/
COPY packages/rules/package.json packages/rules/
COPY packages/jira/package.json packages/jira/
COPY packages/ai/package.json packages/ai/
COPY packages/simulator/package.json packages/simulator/
RUN pnpm install --frozen-lockfile
# next build type-checks the whole panel project, vitest.config.ts included.
COPY tsconfig.base.json vitest.shared.ts ./
COPY apps/api apps/api
COPY apps/panel apps/panel
COPY packages packages
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @peregrine/api... --filter @peregrine/panel... run build \
  && pnpm --filter @peregrine/api deploy --prod --legacy /out \
  && cp -r apps/panel/.next/static apps/panel/.next/standalone/apps/panel/.next/static

# The read-only web panel: docker build --target panel .
FROM node:22-alpine AS panel
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3001 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/panel/.next/standalone ./
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO /dev/null http://127.0.0.1:3001/sign-in || exit 1
CMD ["node", "apps/panel/server.js"]

# The central service, the default target.
FROM node:22-alpine AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "dist/main.js"]
