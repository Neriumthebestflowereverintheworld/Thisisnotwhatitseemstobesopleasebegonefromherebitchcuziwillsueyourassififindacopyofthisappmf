// neritium:// deeplink parsing, shared by main process (no electron imports here
// so vitest can cover it). same strict allowlist as the link server: fixed
// entity types, opaque catalog tokens only.
export const DEEP_LINK_SCHEME = "neritium";

// Links minted before the rebrand (the share redirector, support emails) still
// use liner://, so we keep answering that scheme too and only advertise the new
// one. Both parse into the exact same targets.
export const LEGACY_DEEP_LINK_SCHEMES = ["liner"] as const;

export const DEEP_LINK_SCHEMES: readonly string[] = [
  DEEP_LINK_SCHEME,
  ...LEGACY_DEEP_LINK_SCHEMES,
];

const DEEP_LINK_IDS: Record<string, RegExp> = {
  // youtube channel ids, always UC + 22 base64url chars
  artist: /^UC[A-Za-z0-9_-]{22}$/,
  // innertube album browse ids, e.g. MPREb_xCxkOKReFZv
  album: /^MPRE[A-Za-z0-9_-]{4,64}$/,
  // catalog playlists (VLPL…/PL…) and user playlists (uuid / pl-…),
  // all just opaque tokens from the same safe charset
  playlist: /^[A-Za-z0-9_-]{8,64}$/,
  // youtube video ids are always 11 base64url chars
  track: /^[A-Za-z0-9_-]{11}$/,
  // one-time password reset links from the Neritium support email
  "reset-password": /^lrst_[A-Za-z0-9_-]{43}$/,
};

// free-text queries: trim whitespace, cap length, strip URL control junk
const SEARCH_QUERY = /^[^\x00-\x1f]{1,200}$/;

export interface DeeplinkTarget {
  type: "artist" | "album" | "playlist" | "track" | "reset-password" | "search";
  id: string;
}

function isDeeplinkProtocol(protocol: string): boolean {
  return DEEP_LINK_SCHEMES.includes(protocol.replace(/:$/, "").toLowerCase());
}

// Accepted shapes (mobile bridges already take all of these):
//   neritium://track?id=X      host + query (the shape share links mint)
//   neritium://track/X         host + path segment
//   neritium:///track/X        empty authority (os handoff may reformat)
//   neritium:track/X           no authority slashes at all
// and any of them under the legacy liner:// scheme.
export function parseDeeplink(raw: string): DeeplinkTarget | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!isDeeplinkProtocol(url.protocol)) return null;
  const segments = url.pathname.split("/").filter(Boolean);
  const type = (url.hostname || segments.shift() || "").toLowerCase();
  // play/search are assistant-style queries, not catalog ids: whatever text is
  // in `id` (or the path) is searched and the best match plays
  const pattern = type === "play" || type === "search" ? SEARCH_QUERY : DEEP_LINK_IDS[type];
  if (!pattern) return null;
  // exactly one id: the query param wins, path segment is the fallback; two
  // query params are rejected so ?id=a&id=b can't pick a winner
  const ids = url.searchParams.getAll("id");
  if (ids.length > 1) return null;
  let id = ids[0] ?? segments.shift();
  // a path-sourced id must be the only path segment left
  if (!id || (ids.length === 0 && segments.length > 0)) return null;
  // path-sourced ids keep the safe-token charset, but a search query from a
  // path segment is percent-encoded free text (neritium://search/hello%20world)
  if (ids.length === 0) {
    try {
      id = decodeURIComponent(id);
    } catch {
      return null;
    }
  }
  if (!pattern.test(id)) return null;
  return { type: (type === "play" ? "search" : type) as DeeplinkTarget["type"], id };
}

export function findDeeplinkArg(argv: string[]): string | undefined {
  const prefixes = DEEP_LINK_SCHEMES.flatMap((scheme) => [`${scheme}://`, `${scheme}:`]);
  return argv.find((arg) => {
    const lower = arg.toLowerCase();
    return prefixes.some((prefix) => lower.startsWith(prefix));
  });
}
