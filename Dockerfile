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
ENV HOST=0.0.0.0 PORT=8787 MAX_UPLOAD_MB=2048 MAX_JOBS=2
EXPOSE 8787
RUN mkdir -p /app/.data && chown node:node /app/.data
USER node
CMD ["node", "server/index.mjs"]
