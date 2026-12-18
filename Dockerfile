# syntax=docker/dockerfile:1.7

# Build stage
FROM node:22-slim AS builder

WORKDIR /app

# Use the pnpm version pinned in package.json
RUN corepack enable && corepack prepare pnpm@10.16.0 --activate

# Install dependencies first to maximize Docker layer caching
COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --config.strict-peer-dependencies=false --config.dangerously-allow-all-builds=true

# Build the application
COPY . .
RUN pnpm run build


# Runtime stage
FROM node:22-slim AS production

WORKDIR /app

ENV NODE_ENV=production

RUN corepack enable && corepack prepare pnpm@10.16.0 --activate

COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --prod --frozen-lockfile --config.strict-peer-dependencies=false --config.dangerously-allow-all-builds=true

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/config ./config
COPY --from=builder /app/scripts/seed-development-users.mjs ./scripts/seed-development-users.mjs
COPY --from=builder /app/scripts/run-shared-event-dispatcher.mjs ./scripts/run-shared-event-dispatcher.mjs

EXPOSE 3000

# Seed is a no-op outside NODE_ENV=development. In development it runs before NestJS.
CMD ["sh", "-c", "node scripts/seed-development-users.mjs && node dist/main.js"]
