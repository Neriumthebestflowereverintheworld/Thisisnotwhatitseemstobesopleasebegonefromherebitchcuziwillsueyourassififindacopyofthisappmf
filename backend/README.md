# Neritium self-hosted backend

Everything the Cloudflare deployment runs across four Workers — the main API
(auth, library, playback, lyrics), the listen-party relay, shared playlists and
the Discord bot (slash commands, presence, voice bridge) — plus the Node voice
host, on a single VPS with plain Node. No Docker, no Wrangler, no Workers
runtime: Cloudflare-only surfaces are shimmed in-process.

| Cloudflare thing            | Here                                    |
| --------------------------- | --------------------------------------- |
| 4 Workers                   | 1 Node HTTP server, path-dispatched     |
| Durable Objects (room/gateway/voice bridge) | class instances, sqlite storage + alarms (`runtime/durable.js`) |
| D1 (shared playlists)       | sqlite, migrations auto-applied (`runtime/store.js`) |
| KV `BOT_STATE`              | sqlite table with TTLs                  |
| Cron `* * * * *`            | `setInterval` in-process                |
| `request.cf` geo            | reverse-proxy headers (see Geo below)   |
| WebSocket hibernation API   | real `ws` sockets bridged to the DO     |

## What runs where

- `node backend/server.js` — API (`/v1/*`), party relay (`/rooms`, `/create`),
  shared playlists (`/playlists/*`), Discord bot
  (`/activity`, `/announcements`, `/interactions`, `/voice/*`, health).
- `node discord-bot/voice-host/dist/voice-host.js` — joins Discord voice
  channels (needs real UDP; separate process).
- `node stems-service/src/server.js` — optional Demucs stem separation
  (port 8788, needs Python + `demucs` installed).

## Requirements

- Node ≥ 22.10 (24 recommended), Linux VPS with outbound UDP.
- A domain with TLS — the app refuses plain-HTTP API hosts. Caddy is the
  easiest reverse proxy (automatic certificates).
- A Supabase project with `api-worker/sql/schema.sql` applied (the Postgres
  side stays in Supabase; only D1/KV/DO moved local).
- A Discord application (bot token + public key) for the bot and voice host.

## Setup

```sh
# 1. Build the worker bundles (esbuild, one-off per deploy)
cd backend && npm install && npm run build

# 2. Voice host dependencies (discord.js + native crypto)
cd ../discord-bot/voice-host && npm install

# 3. Configure
cd ../backend && cp .env.example .env && nano .env   # fill JWT_SECRET etc.

# 4. Run (systemd units below)
node server.js
```

The sqlite database lives in `backend/data/state.db` — party rooms, bot state and
shared playlists. Back it up like any file; delete it to reset.

### Environment

`.env.example` documents every key. The important ones:

- `JWT_SECRET` (required) — access tokens + stream signing.
- `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` — the Postgres API.
- `VOICE_HOST_SECRET` — shared between the bot and the voice host.
- `DISCORD_BOT_TOKEN` / `DISCORD_PUBLIC_KEY` — omit the token to run without
  the bot entirely.
- `ALLOWED_ORIGINS` — `*` by default; restrict to your app origins in
  production.

### Voice host (separate process)

```sh
WORKER_URL=http://127.0.0.1:8787 \
NERITIUM_API=http://127.0.0.1:8787 \
DISCORD_BOT_TOKEN=... VOICE_HOST_SECRET=... \
SHARD_ID=0 SHARD_COUNT=2 \
node discord-bot/voice-host/dist/voice-host.js
```

It dials `WORKER_URL/voice/ws` (the in-process bridge), resolves tracks through
`NERITIUM_API` and streams voice to Discord. `SHARD_COUNT` must stay `2` — the
gateway DO owns shard `[1,2]`, the voice host owns `[0,2]`.

## TLS reverse proxy

The desktop/mobile apps require `https://` API bases, so terminate TLS in
front. The production host is `api.neritium.xyz`; a Caddyfile that serves it:

```
api.neritium.xyz {
    reverse_proxy 127.0.0.1:8787
}
```

Any nginx/Apache setup works too — the server speaks plain HTTP/1.1 with
WebSocket upgrades on `/voice/ws`.

## Geo blocking

Cloudflare's `request.cf` does not exist on a VPS. Options:

- **Behind a Cloudflare proxy (orange cloud):** `cf-ipcountry` arrives on
  every request; RU/BY blocking works unchanged. ASN-level VPN blocking is
  Cloudflare-Enterprise-only, so it degrades to country-only unless you inject
  `GEO_ASN_HEADER` yourself.
- **Your own reverse proxy:** inject `GEO_COUNTRY_HEADER` (default
  `cf-ipcountry`) and optionally `GEO_ASN_HEADER` per request.
- **Nothing injected:** the gate allows everything (the client-side gate still
  blocks by timezone/language). `GEO_BLOCK_DISABLED=1` makes this explicit.

## Pointing clients at this backend

At client build time:

- `VITE_API_URL=https://api.neritium.xyz`
- `VITE_PARTY_RELAY_URL=https://api.neritium.xyz`
- `VITE_SHARED_PLAYLISTS_URL=https://api.neritium.xyz`
- `VITE_ANNOUNCEMENTS_URL=https://api.neritium.xyz`
- Discord bot: `API_BASE=https://api.neritium.xyz` (the default when the bot
  runs in the same `server.js` process).

## systemd

`/etc/systemd/system/neritium-backend.service`:

```ini
[Unit]
Description=Neritium backend (api + party + playlists + bot)
After=network-online.target

[Service]
WorkingDirectory=/opt/neritium/backend
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/neritium-voice.service`:

```ini
[Unit]
Description=Neritium voice host
After=network-online.target neritium-backend.service

[Service]
WorkingDirectory=/opt/neritium
ExecStart=/usr/bin/node discord-bot/voice-host/dist/voice-host.js
Environment=WORKER_URL=http://127.0.0.1:8787
Environment=NERITIUM_API=http://127.0.0.1:8787
Environment=DISCORD_BOT_TOKEN=SET_ME
Environment=VOICE_HOST_SECRET=SET_ME
Environment=SHARD_ID=0
Environment=SHARD_COUNT=2
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

(Secrets can also live in `backend/.env` for the backend; the voice host reads
`WORKER_URL`/`NERITIUM_API`/`DISCORD_BOT_TOKEN`/`VOICE_HOST_SECRET` from its
own environment.)

```sh
sudo systemctl enable --now neritium-backend neritium-voice
journalctl -u neritium-backend -f
```

## Updating

```sh
git pull
cd backend && npm install && npm run build
sudo systemctl restart neritium-backend neritium-voice
```

Sqlite migrations for shared playlists apply automatically at boot.
