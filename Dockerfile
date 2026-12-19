# Quote app + PrusaSlicer in one container.
#   docker build -t print-quote .
#   docker run -p 8787:8787 -v print-quote-data:/app/.data print-quote
FROM node:22-trixie-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends prusa-slicer \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY server ./server
COPY package.json ./
# SLICER_* are small-server defaults (Render free: 512 MB). Raise them on a bigger machine.
ENV HOST=0.0.0.0 PORT=8787 MAX_UPLOAD_MB=2048 MAX_JOBS=2 \
    SLICER_THREADS=1 SLICER_MEMORY_MB=390 SLICE_TMP_DIR=/app/.data/tmp
EXPOSE 8787
RUN mkdir -p /app/.data && chown node:node /app/.data
USER node
# A small heap: the server only streams files and keeps small caches.
CMD ["node", "--max-old-space-size=128", "server/index.mjs"]
