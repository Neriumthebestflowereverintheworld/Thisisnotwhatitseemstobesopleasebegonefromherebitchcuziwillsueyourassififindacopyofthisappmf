import { DES } from "des.js";
import { platformFetch } from "@/platform/http";
import { isAbortError } from "@/shared/utils/abort";

/**
 * JioSaavn's public web API. It is an independent catalog (Indian music plus
 * licensed international tracks), so it can serve a track when YouTube has no
 * stream for it. Only public endpoints are used; no account or DRM is
 * bypassed.
 *
 * Media URLs arrive DES-encrypted in the song payload. The key is the public
 * web-player key, and the decrypted URL is the same CDN file the JioSaavn web
 * player requests.
 */
const API = "https://www.jiosaavn.com/api.php";
const DES_KEY = "38346591";
const REQUEST_HEADERS = {
  Accept: "application/json",
  Referer: "https://www.jiosaavn.com/",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

export interface JioSaavnArtist {
  name: string;
}

export interface JioSaavnCandidate {
  id: string;
  title: string;
  artists: string[];
  album: string | null;
  durationMs: number;
  coverUrl: string | null;
  encryptedMediaUrl: string;
  has320: boolean;
}

interface JioSaavnSongPayload {
  id?: string;
  title?: string;
  subtitle?: string;
  image?: string;
  more_info?: {
    album?: string;
    duration?: string;
    "320kbps"?: string;
    encrypted_media_url?: string;
    artistMap?: {
      primary_artists?: JioSaavnArtist[];
      featured_artists?: JioSaavnArtist[];
    };
  };
}

interface SearchResponse {
  results?: JioSaavnSongPayload[];
}

function decodeHtml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
}

function decodeMediaUrl(encrypted: string): string | null {
  try {
    const bytes = Uint8Array.from(atob(encrypted), (char) => char.charCodeAt(0));
    const key = new TextEncoder().encode(DES_KEY);
    const cipher = new DES({ key, type: "decrypt", padding: false });
    const plain = Uint8Array.from(cipher.update(bytes));
    let end = plain.length;
    // PKCS#5 padding (the web player's URLs are block padded).
    const pad = plain[end - 1] ?? 0;
    if (pad > 0 && pad <= 8 && end - pad >= 0) end -= pad;
    const url = new TextDecoder().decode(plain.subarray(0, end)).trim();
    if (!/^https?:\/\//i.test(url)) return null;
    // The web player stores the stem without its container extension and
    // appends `.mp4` when building the request.
    return /\.(mp4|m4a|aac|mp3)$/i.test(url) ? url : `${url}.mp4`;
  } catch {
    return null;
  }
}

function toCandidate(song: JioSaavnSongPayload): JioSaavnCandidate | null {
  const info = song.more_info ?? {};
  const encrypted = info.encrypted_media_url;
  if (!song.id || !song.title || !encrypted) return null;
  const artists = [
    ...(info.artistMap?.primary_artists ?? []),
    ...(info.artistMap?.featured_artists ?? []),
  ]
    .map((artist) => decodeHtml(artist.name ?? "").trim())
    .filter(Boolean);
  if (artists.length === 0) {
    const subtitleArtist = (song.subtitle ?? "").split(" - ")[0] ?? "";
    artists.push(...subtitleArtist.split(",").map((name) => decodeHtml(name).trim()).filter(Boolean));
  }
  return {
    id: song.id,
    title: decodeHtml(song.title).trim(),
    artists,
    album: info.album ? decodeHtml(info.album) : null,
    durationMs: Math.round(Number(info.duration ?? 0) * 1000),
    coverUrl: song.image ? decodeHtml(song.image) : null,
    encryptedMediaUrl: encrypted,
    has320: info["320kbps"] === "true",
  };
}

async function requestJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await platformFetch(url, { signal, headers: REQUEST_HEADERS });
  if (!response.ok) throw new Error(`JioSaavn answered HTTP ${response.status}`);
  return (await response.json()) as T;
}

export async function searchJioSaavn(query: string, signal?: AbortSignal): Promise<JioSaavnCandidate[]> {
  const params = new URLSearchParams({
    __call: "search.getResults",
    q: query,
    _format: "json",
    _marker: "0",
    api_version: "4",
    ctx: "web6dot0",
    n: "12",
    p: "1",
  });
  const payload = await requestJson<SearchResponse>(`${API}?${params.toString()}`, signal);
  return (payload.results ?? []).map(toCandidate).filter((item): item is JioSaavnCandidate => item !== null);
}

export interface JioSaavnStream {
  url: string;
  mimeType: string;
  bitrate: number;
  expiresAtMs: null;
}

export function resolveJioSaavnMedia(candidate: JioSaavnCandidate): JioSaavnStream {
  const decrypted = decodeMediaUrl(candidate.encryptedMediaUrl);
  if (!decrypted) throw new Error("JioSaavn media URL could not be decrypted");
  const url = candidate.has320 ? decrypted.replace(/_96\.mp4$/i, "_320.mp4") : decrypted;
  return {
    url,
    mimeType: "audio/mp4",
    bitrate: candidate.has320 ? 320_000 : 96_000,
    expiresAtMs: null,
  };
}

export { decodeHtml as __decodeJioSaavnHtml };
export { decodeMediaUrl as __decodeJioSaavnMediaUrl };
