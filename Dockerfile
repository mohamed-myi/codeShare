# syntax=docker/dockerfile:1.7

FROM node:22-bookworm-slim AS base
ENV CI="true"
ENV PNPM_HOME="/pnpm"
ENV PATH="${PNPM_HOME}:${PATH}"
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.32.1 --activate

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json biome.json .npmrc ./
COPY apps/client/package.json apps/client/package.json
COPY apps/server/package.json apps/server/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY load-tests/package.json load-tests/package.json
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm build
RUN pnpm prune --prod
RUN pnpm install --prod --frozen-lockfile --offline

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV="production"
ENV PORT="8080"
WORKDIR /app

RUN groupadd --system --gid 1001 codeshare \
  && useradd --system --uid 1001 --gid codeshare --home-dir /app codeshare
RUN mkdir -p /app/logs \
  && chown -R codeshare:codeshare /app/logs

COPY --from=build --chown=codeshare:codeshare /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=build --chown=codeshare:codeshare /app/node_modules ./node_modules
COPY --from=build --chown=codeshare:codeshare /app/apps/server/package.json ./apps/server/package.json
COPY --from=build --chown=codeshare:codeshare /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=build --chown=codeshare:codeshare /app/apps/server/dist ./apps/server/dist
COPY --from=build --chown=codeshare:codeshare /app/apps/client/dist ./apps/client/dist
COPY --from=build --chown=codeshare:codeshare /app/packages/db/package.json ./packages/db/package.json
COPY --from=build --chown=codeshare:codeshare /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=build --chown=codeshare:codeshare /app/packages/db/dist ./packages/db/dist
COPY --from=build --chown=codeshare:codeshare /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build --chown=codeshare:codeshare /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=build --chown=codeshare:codeshare /app/packages/shared/dist ./packages/shared/dist

USER codeshare
EXPOSE 8080
CMD ["node", "apps/server/dist/index.js"]
