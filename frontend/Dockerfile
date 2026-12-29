# syntax=docker/dockerfile:1.7

# Keep Node aligned with CI (.github/workflows/ci.yml).
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --fund=false --audit=false
COPY tsconfig.json vite.config.ts index.html components.json ./
COPY scripts ./scripts
COPY public ./public
COPY src ./src
ARG VITE_API_BASE=
ENV VITE_API_BASE=$VITE_API_BASE
RUN npm run build

FROM nginx:1.31-alpine AS runtime
# Run nginx unprivileged on port 8080. Replace the stock main config so the pid
# file lives in /tmp and logs go to the container stdout/stderr; cache/temp
# paths stay under /var/cache/nginx (a writable tmpfs in Compose).
RUN mkdir -p /etc/nginx/snippets /usr/share/nginx/html && \
    printf '%s\n' \
      'worker_processes auto;' \
      'error_log /dev/stderr warn;' \
      'pid /tmp/nginx.pid;' \
      '' \
      'events {' \
      '    worker_connections 1024;' \
      '}' \
      '' \
      'http {' \
      '    include /etc/nginx/mime.types;' \
      '    default_type application/octet-stream;' \
      '    access_log /dev/stdout;' \
      '    sendfile on;' \
      '    keepalive_timeout 65;' \
      '    include /etc/nginx/conf.d/*.conf;' \
      '}' \
      > /etc/nginx/nginx.conf && \
    chown -R nginx:nginx /var/cache/nginx /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY security-headers.conf /etc/nginx/snippets/hng-security-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html
RUN chown -R nginx:nginx /usr/share/nginx/html
EXPOSE 8080
USER nginx
HEALTHCHECK --interval=15s --timeout=5s --retries=5 --start-period=10s \
    CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
