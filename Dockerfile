# syntax=docker/dockerfile:1
#
# Multi-stage build.
#
# The JS bundle is architecture-independent, so it is built on the (fast) build
# host via $BUILDPLATFORM. The RUNTIME stage, however, MUST be the native target
# architecture — otherwise the published "arm64" image ships an amd64 `bun`
# binary and crashes with `exec format error` on real ARM hardware (issue #176).
# That is exactly what `FROM --platform=$BUILDPLATFORM ... AS release` used to do.

# ---- dependencies (build-host arch) ---------------------------------------
FROM --platform=$BUILDPLATFORM oven/bun:1.2 AS deps
WORKDIR /app
RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      python3 build-essential && \
    rm -rf /var/lib/apt/lists/*
COPY package.json bun.lockb ./
RUN bun install --frozen-lockfile

# ---- build (build-host arch) ----------------------------------------------
FROM --platform=$BUILDPLATFORM oven/bun:1.2 AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# PUBLIC_* vars are inlined into the client bundle at build time.
ARG PUBLIC_ORIGIN="http://localhost:5173"
ARG PORT=5173
ARG PUBLIC_HTTPS_ONLY="false"
ARG PUBLIC_SIGNUP_DISABLED="false"
ARG BODY_SIZE_LIMIT="5000000"
ENV NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=4096" \
    PUBLIC_ORIGIN=${PUBLIC_ORIGIN} \
    PUBLIC_HTTPS_ONLY=${PUBLIC_HTTPS_ONLY} \
    PUBLIC_SIGNUP_DISABLED=${PUBLIC_SIGNUP_DISABLED}
RUN bunx --bun svelte-kit sync && bun --bun run build
# Prune dev dependencies in place; the runtime needs prod deps only. All prod
# deps are pure JS (sqlite is bun's built-in bun:sqlite), so the resulting
# node_modules is portable across architectures.
RUN bun install --frozen-lockfile --production

# ---- release (NATIVE target arch — no --platform override) ----------------
FROM oven/bun:1.2 AS release
LABEL maintainer="Grimoire Developers <contact@grimoire.pro>"
LABEL description="Bookmark manager for the wizards"
LABEL org.opencontainers.image.source="https://github.com/senshinya/grimoire"

# gosu: drop privileges after fixing bind-mount ownership (issue #184).
# wget: used by the HEALTHCHECK below.
RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      gosu wget && \
    rm -rf /var/lib/apt/lists/*

RUN adduser --disabled-password --gecos '' grimoire && \
    mkdir -p /app/data && \
    chown -R grimoire:grimoire /app/data
WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/build ./build
COPY --from=build /app/migrations ./migrations
COPY --from=build /app/migrate.js ./migrate.js
COPY --from=build /app/package.json ./package.json
COPY docker-entrypoint.sh /
RUN chmod +x /docker-entrypoint.sh

ARG PUBLIC_ORIGIN="http://localhost:5173"
ARG PORT=5173
ARG PUBLIC_HTTPS_ONLY="false"
ARG PUBLIC_SIGNUP_DISABLED="false"
ARG BODY_SIZE_LIMIT="5000000"
ENV NODE_ENV=production \
    PUBLIC_ORIGIN=${PUBLIC_ORIGIN:-http://localhost:5173} \
    ORIGIN=${PUBLIC_ORIGIN:-http://localhost:5173} \
    PORT=${PORT:-5173} \
    PUBLIC_HTTPS_ONLY=${PUBLIC_HTTPS_ONLY:-false} \
    PUBLIC_SIGNUP_DISABLED=${PUBLIC_SIGNUP_DISABLED:-false} \
    BODY_SIZE_LIMIT=${BODY_SIZE_LIMIT:-5000000}

# Entrypoint runs as root (to chown the data volume) and then drops to the
# unprivileged 'grimoire' user via gosu — so we intentionally do NOT set USER here.
EXPOSE ${PORT}
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:$PORT/api/health || exit 1
ENTRYPOINT ["/docker-entrypoint.sh"]
