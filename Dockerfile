# syntax=docker/dockerfile:1

# Stage 1: Build the Vue 3 + TypeScript frontend bundle
FROM node:24-alpine AS frontend-builder
WORKDIR /app/frontend
RUN npm install -g pnpm@11.14.0
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm run build

# Stage 2: Compile the self-contained Go server with embedded frontend/dist
FROM golang:1.26-alpine AS backend-builder
WORKDIR /app
COPY go.mod main.go embed_prod.go embed_dev.go ./
COPY server/ ./server/
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/homewire .

# Stage 3: Minimal non-root runtime image (no Node.js required)
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata \
    && adduser -D -H -u 10001 appuser

COPY --from=backend-builder /out/homewire /usr/local/bin/homewire

ENV HOST=0.0.0.0
ENV PORT=7420

EXPOSE 7420
USER 10001:10001

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD wget -qO- "http://127.0.0.1:${PORT:-7420}/api/health" >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/homewire"]
