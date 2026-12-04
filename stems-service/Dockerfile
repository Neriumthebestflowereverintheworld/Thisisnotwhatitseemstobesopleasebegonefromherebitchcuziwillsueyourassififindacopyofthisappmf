# Neritium stems service — CPU Demucs behind a tiny JSON API.
# Demucs (and torch) are the heavy part; the service itself has no npm deps.
FROM node:20-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-pip ffmpeg \
  && rm -rf /var/lib/apt/lists/*

RUN pip3 install --no-cache-dir --break-system-packages demucs

WORKDIR /app
COPY package.json ./
COPY src ./src

ENV STEMS_HOST=0.0.0.0 \
    STEMS_PORT=8788 \
    STEMS_CACHE_DIR=/data \
    STEMS_DEMUCS_BIN=demucs

VOLUME ["/data"]
EXPOSE 8788

CMD ["node", "src/server.js"]
