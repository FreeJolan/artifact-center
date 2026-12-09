# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /src
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && node scripts/build-node.mjs

FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/FreeJolan/artifact-center"
LABEL org.opencontainers.image.description="Self-hostable artifact hosting for AI agents"
LABEL org.opencontainers.image.licenses="Apache-2.0"
WORKDIR /app
COPY --from=build --chown=node:node /src/dist/node ./
ENV NODE_ENV=production PORT=8787 HOST=0.0.0.0
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8787/healthz >/dev/null || exit 1
CMD ["node", "index.mjs"]
