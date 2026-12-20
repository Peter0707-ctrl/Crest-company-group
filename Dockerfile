# ==============================================================================
# CREST GROUP - Production Multi-Stage Hardened Dockerfile (Node.js 24 Slim)
# - Stage 1 builds static Vite bundle (devDependencies isolated from runtime)
# - Stage 2 runs zero-dependency Node 24 security server as non-root `node` user
# ==============================================================================

FROM node:24-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html tsconfig.json vite.config.ts tailwind.config.js postcss.config.js ./
COPY public ./public
COPY src ./src

RUN npx tsc --noEmit && npm run build

FROM node:24-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV SERVE_STATIC=true
ENV HOST=0.0.0.0
ENV PORT=4000
ENV CREST_DATA_DIR=/data

COPY --from=builder /app/dist ./dist
COPY server ./server
COPY package.json ./package.json

RUN mkdir -p /data && chown -R node:node /app /data

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Fix mounted volume ownership at boot, then drop privileges to non-root `node`
CMD ["sh", "-c", "mkdir -p \"${CREST_DATA_DIR:-/data}\" && chown -R node:node \"${CREST_DATA_DIR:-/data}\" && exec su -s /bin/sh node -c 'node server/server.mjs'"]
