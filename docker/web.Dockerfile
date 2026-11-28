# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/mcp-server/package.json packages/mcp-server/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

RUN pnpm install --frozen-lockfile

COPY packages packages
COPY apps/web apps/web

RUN pnpm --filter @colla/shared build && pnpm --filter @colla/web build

FROM node:22-alpine AS runtime
RUN addgroup -S colla && adduser -S colla -G colla
WORKDIR /app

ENV NODE_ENV=production
COPY --from=build --chown=colla:colla /repo/apps/web/.next/standalone ./
COPY --from=build --chown=colla:colla /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=colla:colla /repo/apps/web/public ./apps/web/public

USER colla
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
