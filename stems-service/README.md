# Neritium stems service

Self-hosted Demucs separation for Neritium. This is the service the API Worker
proxies to when `STEMS_SERVICE_URL` is set — it implements exactly the contract
in [`api-worker/src/stems.ts`](../api-worker/src/stems.ts):

```
GET  /health                       → { ok, model, demucs, cacheDir }
POST /separate  { trackId, audioUrl } → { trackId, stems: [{ name, url }] }
GET  /stems/<trackId>/<file>       → audio bytes (Range requests supported)
```

The Worker cannot run the model (128 MB isolate vs. minutes of CPU and gigabytes
of RAM), so this process owns the work and the files. No npm dependencies: Node's
`http`, `fetch` and `child_process` only.

## Requirements

- Node.js 20+
- `demucs` on `PATH` (`pip install demucs`), or point `STEMS_DEMUCS_BIN` at it
- `ffmpeg` available to Demucs for compressed inputs (m4a/mp3/opus)

```bash
pip install demucs        # pulls torch; a GPU makes it ~10x faster
npm run stems:service     # from the repo root
```

Startup prints the bound URL, the Demucs command and the cache directory:

```
neritium stems service on http://127.0.0.1:8788
  demucs: demucs -n htdemucs
  cache:  /path/to/repo/.stems-cache
  auth:   open (set STEMS_SERVICE_TOKEN)
```

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `STEMS_HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` in a container. |
| `STEMS_PORT` | `8788` | Port (`0` picks a free one). |
| `STEMS_CACHE_DIR` | `./.stems-cache` | Where separated stems are stored. |
| `STEMS_DEMUCS_BIN` | `demucs` | Executable, may include args: `python -m demucs`. Quotes are honoured. |
| `STEMS_DEMUCS_MODEL` | `htdemucs` | Demucs model name. |
| `STEMS_DEMUCS_DEVICE` | auto | Passed as `-d`, e.g. `cuda` or `cpu`. |
| `STEMS_DEMUCS_ARGS` | unset | Extra flags passed to Demucs, e.g. `--mp3 --mp3-bitrate 320` to cache MP3 stems instead of WAV (much smaller, same separation). |
| `STEMS_SERVICE_TOKEN` | unset | If set, `/separate` requires `Authorization: Bearer <token>`. |
| `STEMS_PUBLIC_BASE_URL` | bound address | Origin used in the stem URLs returned to clients. Set this behind a proxy or tunnel. |
| `STEMS_MAX_CONCURRENT` | `1` | Parallel Demucs processes (each is memory-hungry). |
| `STEMS_JOB_TIMEOUT_MS` | `600000` | Hard limit per separation. |
| `STEMS_MAX_AUDIO_MB` | `200` | Largest track download accepted. |

## Caching

Stems live at `<cacheDir>/<trackId>/<stem>.<ext>` and are reused on every later
request — the caller's `audioUrl` is a short-lived signed URL, so the cache is
keyed by track id, not by URL. Concurrent requests for one track share a single
job. Delete a track's directory to force a fresh separation.

## Wiring it to the app

On the Worker (`api-worker`):

```bash
cd api-worker
npx wrangler secret put STEMS_SERVICE_URL    # https://stems.example.com
npx wrangler secret put STEMS_SERVICE_TOKEN  # same value as STEMS_SERVICE_TOKEN here
```

The desktop app does not need the Worker: it runs Demucs locally when the CLI is
installed (`NERITIUM_DEMUCS_PATH` overrides the lookup). The Worker path exists
for the web build and for machines without a local install.

## Docker

```bash
docker build -t neritium-stems stems-service
docker run -p 8788:8788 -v stems:/data \
  -e STEMS_SERVICE_TOKEN=change-me \
  -e STEMS_PUBLIC_BASE_URL=http://127.0.0.1:8788 \
  neritium-stems
```

`STEMS_HOST=0.0.0.0` is set in the image. The image installs CPU torch; add
`--gpus all` and `STEMS_DEMUCS_DEVICE=cuda` with an NVIDIA base image if you
need GPU speed.

## Tests

```bash
npx vitest run stems-service
```

They drive the real HTTP surface with a fake `demucs` executable, so they need
no model, GPU or network beyond loopback.
