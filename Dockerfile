# syntax=docker/dockerfile:1

# Web image: SvelteKit on adapter-node.
#
# This is not a static SPA served by nginx, and that is deliberate: the browser
# cannot reach the apiserver (CORS, a private CA, credentials), it needs the
# `/api/k8s/*` proxy this server hosts. This server also holds the one and only
# cluster credential in the system.

# Built once, whatever the image is for: the output is JavaScript, and so are
# the few packages it needs at runtime. Only the last stage is of the target
# architecture, which spares an arm64 image a build under emulation.
FROM --platform=$BUILDPLATFORM node:24-alpine AS deps
WORKDIR /app
ENV CI=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
WORKDIR /app
COPY . .
RUN pnpm build

# Runtime dependencies only. They fit on one hand: everything client-side is
# already compiled into the bundle by Vite.
FROM --platform=$BUILDPLATFORM node:24-alpine AS runtime-deps
WORKDIR /app
ENV CI=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

FROM node:24-alpine AS runtime
WORKDIR /app

# uid 10001 to match the Deployment's `runAsUser`. A fixed uid keeps the pod
# from running as root the day someone drops the securityContext.
RUN addgroup -g 10001 -S app && adduser -u 10001 -S app -G app

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    BODY_SIZE_LIMIT=2M \
    # Behind Traefik: without these two variables adapter-node compares the
    # request origin to `http://localhost:3000` and rejects every POST with 403.
    PROTOCOL_HEADER=x-forwarded-proto \
    HOST_HEADER=x-forwarded-host

COPY --from=runtime-deps --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/build ./build
COPY --from=build --chown=root:root /app/package.json ./package.json
# The WebSocket wrapper and the modules it shares with the SvelteKit server:
# `adapter-node` serves HTTP only, so `exec` cannot live in a route.
COPY --from=build --chown=root:root /app/server.js ./server.js
COPY --from=build --chown=root:root /app/server ./server
COPY --from=build --chown=root:root /app/LICENSE /app/THIRD-PARTY-NOTICES.md ./

USER 10001
EXPOSE 3000

# No HEALTHCHECK: Kubernetes probes /healthz and /readyz itself, and a Docker
# healthcheck would run an extra shell in every pod.
CMD ["node", "server.js"]
