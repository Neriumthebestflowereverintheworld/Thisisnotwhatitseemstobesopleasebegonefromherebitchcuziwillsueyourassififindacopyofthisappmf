# neritium-discord-bot

Neritium's Discord bot as a Cloudflare Worker. Zero runtime dependencies —
plain `fetch` + WebCrypto (Ed25519 interaction verification).

## What it does

| Feature | How |
| --- | --- |
| Download links | Cron (every minute) watches `latest.json` in `Neritium/neritium-releases`; on a new version it posts a per-platform embed to the downloads channel |
| Changelogs | Same cron, posted to the changelogs channel (notes from `latest.json` + GitHub release body) |
| App status | Cron keeps ONE editable card in the status channel (latest version, release age, API health). Slash `/status` answers with a fresh snapshot |
| Slash commands | `/status`, `/downloads`, `/changelog`, `/play [query]` (returns a `neritium://play?id=…` link that opens the app and plays the best match) |

Voice/audio playback cannot run on Workers (no UDP) — `/play` hands the song to
the app on a device instead.

## Deployed

- Served by the self-hosted backend → `https://api.neritium.xyz` (see `backend/README.md`)
- Channels: changelogs `1574889942021046282`, status `1576152616864456744`,
  downloads `1576269625589501962` (guild `1574848023568195715`)
- KV: `BOT_STATE` (stores the last posted release version)

## Secrets

```
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put DISCORD_PUBLIC_KEY
```

## One-time Discord portal step

Discord Developer Portal → the **Neritium** application → Interactions
Endpoint URL:

```
https://api.neritium.xyz/interactions
```

Slash commands were registered globally (`node scripts/register.mjs` — reads
`DISCORD_BOT_TOKEN` from the environment or `discord-bot/.dev.vars`).

## Develop

```
npx wrangler dev --test-scheduled   # then curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"
npx wrangler deploy
```
