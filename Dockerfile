# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:22-alpine

FROM ${NODE_IMAGE} AS builder
WORKDIR /app

# Use China npm mirror for fast, reliable dependency installation on Alibaba Cloud ECS
RUN npm config set registry https://registry.npmmirror.com

COPY package.json ./
RUN npm install --legacy-peer-deps --no-audit --no-fund

COPY . .
RUN npm run build

FROM ${NODE_IMAGE} AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV NODE_OPTIONS=--max-old-space-size=384

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/src/shared ./src/shared
COPY --from=builder /app/src/lib ./src/lib
COPY --from=builder /app/src/server ./src/server

RUN apk add --no-cache fontconfig ttf-dejavu && mkdir -p /app/data

EXPOSE 3000

CMD ["./node_modules/.bin/tsx", "server.ts"]
