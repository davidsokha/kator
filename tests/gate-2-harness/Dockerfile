# Reproducible Gate 2 test image (online dependency installation isolated to build stage only).
FROM node:22.23.2-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers

# System dependencies: FFmpeg/FFprobe for media checks + Latin/Khmer fonts for offline text rendering.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      ffmpeg \
      fonts-liberation \
      fonts-noto-core \
    && rm -rf /var/lib/apt/lists/*

# Install pinned OpenFilm 0.5.4 + matching headless Chromium outside the production workspace.
WORKDIR /opt/kator-gate2-openfilm
RUN printf '{\n  "name": "kator-gate2-openfilm",\n  "private": true,\n  "type": "module"\n}\n' > package.json \
    && npm install --no-audit --no-fund --save-exact openfilm@0.5.4 \
    && ./node_modules/.bin/playwright-core install-deps chromium-headless-shell \
    && ./node_modules/.bin/playwright-core install chromium-headless-shell \
    && rm -rf /root/.npm /var/lib/apt/lists/* \
    && chmod -R a+rX /opt/kator-gate2-openfilm /opt/pw-browsers

# Create non-root execution user and copy only the Gate 2 harness scripts.
RUN groupadd --gid 10001 kator \
    && useradd --uid 10001 --gid 10001 --create-home --home-dir /home/kator --shell /bin/sh kator \
    && mkdir -p /opt/kator-gate2-harness /work/originals /work/run /work/exports \
    && chown 10001:10001 /work/run /work/exports

COPY --chmod=0555 generate-fixtures.mjs verify-media.mjs docker-gate2-inner.mjs /opt/kator-gate2-harness/

ENV HOME=/tmp/kator-home \
    XDG_CONFIG_HOME=/tmp/kator-home/.config \
    XDG_CACHE_HOME=/tmp/kator-home/.cache \
    XDG_DATA_HOME=/tmp/kator-home/.local/share \
    OPENFILM_NO_BROWSER=1 \
    PATH="/opt/kator-gate2-openfilm/node_modules/.bin:${PATH}"

USER 10001:10001
WORKDIR /work/run

ENTRYPOINT ["node", "/opt/kator-gate2-harness/docker-gate2-inner.mjs"]
