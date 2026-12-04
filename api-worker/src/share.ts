import { HttpError, type Env } from "./http";

/**
 * Entity share-redirect landing.
 *
 * Clients mint links like https://api.neritium.xyz/track?id=<id> (Discord RPC
 * buttons, copied share links). This handler serves a small card that tries
 * the `neritium://` deeplink and points everyone else at the download page —
 * the same behaviour the static site renders at neritium.xyz/<type>?id=<id>
 * (site/src/lib/ShareRoute.svelte), hosted here so the redirector lives on the
 * API domain that stays up.
 *
 * The page must stay self-contained and framework-free: the backend serves it
 * as plain HTML with no asset pipeline.
 */

const SHARE_TYPES = ["track", "artist", "album", "playlist"] as const;
export type ShareType = (typeof SHARE_TYPES)[number];

export function isShareType(value: string): value is ShareType {
  return (SHARE_TYPES as readonly string[]).includes(value);
}

const FALLBACK_URL = "https://neritium.xyz";

const entityLabels: Record<ShareType, { title: string; lower: string }> = {
  track: { title: "Track", lower: "track" },
  artist: { title: "Artist", lower: "artist" },
  album: { title: "Album", lower: "album" },
  playlist: { title: "Playlist", lower: "playlist" },
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function handleSharePage(
  request: Request,
  env: Env,
  type: string,
  url: URL,
): Promise<Response> {
  if (!isShareType(type)) {
    throw new HttpError(404, "NOT_FOUND", "Unknown share link type.");
  }
  const id = (url.searchParams.get("id") ?? "").trim();
  if (!id || id.length > 256) {
    throw new HttpError(400, "INVALID_INPUT", "A share link needs an id.");
  }
  const label = entityLabels[type];
  const deepLink = `neritium://${type}?id=${encodeURIComponent(id)}`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Neritium · ${escapeHtml(label.title)} share link</title>
<style>
  :root { color-scheme: dark; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    min-height: 100dvh;
    display: grid;
    place-items: center;
    padding: 24px;
    background: #0d0d0f;
    color: #ededf0;
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  section {
    width: 100%;
    max-width: 460px;
    padding: 32px;
    border: 1px solid #232327;
    border-radius: 20px;
    background: #16161a;
    text-align: center;
  }
  img { width: 56px; height: 56px; border-radius: 10px; }
  h1 { margin-top: 20px; font-size: 22px; font-weight: 600; letter-spacing: -0.02em; }
  p { margin: 12px auto 0; max-width: 340px; font-size: 14px; line-height: 1.5; color: #9a9aa2; }
  .row { margin-top: 28px; display: flex; flex-direction: column; gap: 12px; align-items: center; }
  a {
    display: flex; height: 48px; width: 100%; align-items: center; justify-content: center;
    border-radius: 12px; font-size: 14px; font-weight: 600; text-decoration: none;
    transition: filter 150ms ease, color 150ms ease;
  }
  .primary { background: #e0424f; color: #fff; }
  .primary:hover { filter: brightness(1.1); }
  .secondary { border: 1px solid #232327; color: #9a9aa2; }
  .secondary:hover { color: #ededf0; }
</style>
</head>
<body>
<section>
  <h1>${escapeHtml(label.title)} on Neritium</h1>
  <p>This ${escapeHtml(label.lower)} opens in Neritium, a desktop music player with syllable-synced lyrics.</p>
  <div class="row">
    <a class="primary" href="${escapeHtml(deepLink)}">Open in Neritium</a>
    <a class="secondary" href="${FALLBACK_URL}">Don't have it? Get Neritium</a>
  </div>
</section>
<script>
  setTimeout(function () {
    var frame = document.createElement("iframe");
    frame.style.display = "none";
    frame.src = ${JSON.stringify(deepLink)};
    document.body.appendChild(frame);
    setTimeout(function () { frame.remove(); }, 3000);
  }, 700);
</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-request-id": request.headers.get("x-request-id") ?? "",
    },
  });
}
