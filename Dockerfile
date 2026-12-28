# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    PORT=8788 \
    HOST=0.0.0.0 \
    DATA_DIR=/app/data \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    HOME=/tmp \
    TZ=Europe/Berlin

WORKDIR /app

# Brave is the browser the scraper is tested against; RuTracker's Cloudflare
# check blocks headless Chromium from the Playwright npm package.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
    && install -d -m 0755 /etc/apt/keyrings \
    && curl -fsSL https://brave-browser-apt-release.s3.brave.com/brave-browser-archive-keyring.gpg \
         -o /etc/apt/keyrings/brave-browser-archive-keyring.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/brave-browser-archive-keyring.gpg arch=amd64] https://brave-browser-apt-release.s3.brave.com/ stable main" \
         > /etc/apt/sources.list.d/brave-browser-release.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends brave-browser \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY server.js ./
COPY lib ./lib
COPY public ./public

# Run as UID/GID 1000 so a bind-mounted ./data directory owned by the host user is writable.
RUN mkdir -p /app/data /home/app \
    && (getent group 1000 >/dev/null || groupadd -g 1000 app) \
    && (getent passwd 1000 >/dev/null || useradd -u 1000 -g 1000 -M -d /home/app -s /bin/bash app) \
    && chown 1000:1000 /app/data /home/app

USER 1000:1000

EXPOSE 8788
VOLUME ["/app/data"]

CMD ["node", "server.js"]
