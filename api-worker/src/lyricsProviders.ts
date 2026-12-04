/**
 * Extra lyric sources for the public Worker.
 *
 * Each provider is best-effort and independent: a timeout, a 404 or a changed
 * upstream shape only removes that provider from the menu, never the request.
 * LRCLIB stays in playback.ts because it is also the direct client fallback.
 */

export interface WorkerLyricsContributor {
  username: string;
  url?: string;
}

export interface WorkerLyricsAttribution {
  source?: string;
  provider?: string;
  /** Link back to the provider, required by its terms of use. */
  sourceUrl?: string;
  uploader?: WorkerLyricsContributor;
  maker?: WorkerLyricsContributor;
}

export interface WorkerLyricsCandidate {
  provider: string;
  matchedTrack: {
    title: string;
    artists: string[];
    durationMs?: number;
  };
  lyrics: {
    format: "lrc" | "plain" | "richsync";
    content: string;
  };
  contentKind: "line_synced" | "word_synced" | "plain";
  syncLevel: "line_level" | "word_level" | "plain";
  quality: {
    total: number;
    match: number;
    content: number;
    sync: number;
    source: number;
    reasons: string[];
  };
  attribution?: WorkerLyricsAttribution;
}

export interface ProviderResult {
  provider: string;
  candidate: WorkerLyricsCandidate | null;
  error?: string;
}

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TIMEOUT_MS = 7_000;

async function fetchText(
  url: string,
  headers: Record<string, string> = {},
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        accept: "application/json,text/plain,*/*",
        "user-agent": USER_AGENT,
        ...headers,
      },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(
  url: string,
  headers: Record<string, string> = {},
): Promise<unknown | null> {
  const text = await fetchText(url, headers);
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": USER_AGENT,
        ...headers,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) return null;
    return (await res.json()) as unknown;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function number(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\((?:feat|ft|with|remaster|live|version)[^)]*\)/gi, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function titleMatches(query: string, candidate: string): boolean {
  const q = normalize(query);
  const c = normalize(candidate);
  if (!q || !c) return false;
  if (c === q || c.includes(q) || q.includes(c)) return true;
  const qTokens = new Set(q.split(" ").filter(Boolean));
  const cTokens = new Set(c.split(" ").filter(Boolean));
  if (qTokens.size === 0 || cTokens.size === 0) return false;
  let overlap = 0;
  for (const token of qTokens) if (cTokens.has(token)) overlap += 1;
  return overlap / qTokens.size >= 0.75;
}

function artistMatches(query: string, candidates: string[]): boolean {
  const q = normalize(query);
  if (!q) return true;
  for (const candidate of candidates) {
    const c = normalize(candidate);
    if (!c) continue;
    if (c === q || c.includes(q) || q.includes(c)) return true;
    const qParts = new Set(q.split(" ").filter(Boolean));
    const cParts = new Set(c.split(" ").filter(Boolean));
    let overlap = 0;
    for (const token of qParts) if (cParts.has(token)) overlap += 1;
    if (overlap / Math.max(1, qParts.size) >= 0.75) return true;
  }
  return false;
}

function durationMatches(
  requestedMs: number | null,
  candidateMs: number | null,
): boolean {
  if (!requestedMs || !candidateMs) return true;
  return Math.abs(requestedMs - candidateMs) <= 20_000;
}

function isSynced(content: string): boolean {
  return /^\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/m.test(content);
}

function decodeHtml(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/&#10;|&#x0a;/gi, "\n")
    .replace(/&#13;|&#x0d;/gi, "\r")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function decodeBase64(value: string): string | null {
  try {
    const cleaned = value.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) return null;
    const bytes = Uint8Array.from(atob(cleaned), (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

function makeCandidate(options: {
  provider: string;
  trackId: string;
  title: string;
  artist: string;
  matchedTitle: string;
  matchedArtists: string[];
  durationMs: number | null;
  content: string;
  synced: boolean;
  sourceScore: number;
}): WorkerLyricsCandidate {
  const content = decodeHtml(options.content)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
  const syncLevel = options.synced && isSynced(content) ? "line_level" : "plain";
  const lineSynced = syncLevel === "line_level";
  const match = 18;
  const qualityContent = lineSynced ? 30 : 20;
  const sync = lineSynced ? 18 : 0;

  return {
    provider: options.provider,
    matchedTrack: {
      title: options.matchedTitle || options.title,
      artists:
        options.matchedArtists.length > 0
          ? options.matchedArtists
          : [options.artist],
      durationMs: options.durationMs ?? undefined,
    },
    lyrics: {
      format: lineSynced ? "lrc" : "plain",
      content,
    },
    contentKind: lineSynced ? "line_synced" : "plain",
    syncLevel,
    quality: {
      total: match + qualityContent + sync + options.sourceScore,
      match,
      content: qualityContent,
      sync,
      source: options.sourceScore,
      reasons: [`${options.provider}:${options.trackId}`],
    },
  };
}

// ---------------------------------------------------------------------------
// Spicy Lyrics (word-level community and commercial syncs)
// ---------------------------------------------------------------------------

/**
 * Official developer API: https://developers.spicylyrics.org
 *
 * The API is bearer-authenticated. The key lives in the Worker secret
 * `SPICY_LYRICS_API_KEY`; without it the provider is left out entirely rather
 * than failing every lyrics request. Search first because the Worker only
 * knows title/artist/duration, not a Spotify id; then accept only an `exact`
 * match (or the same YouTube id) so a live/remix version's timings are never
 * painted over this recording.
 */

const SPICY_BASE = "https://api.spicylyrics.org";
const SPICY_PROVIDER = "spicy_lyrics";

function timestamp(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function spicyContributor(value: unknown): WorkerLyricsContributor | undefined {
  const item = record(value);
  const username = text(item?.username).trim();
  if (!username) return undefined;
  const url = text(item?.url).trim();
  return { username, ...(url ? { url } : {}) };
}

function spicyAttribution(
  body: Record<string, unknown> | null,
): WorkerLyricsAttribution | undefined {
  if (!body) return undefined;
  const source = text(body.source).trim();
  const provider =
    source === "apple_music"
      ? "Apple Music"
      : source === "spotify"
        ? "Spotify"
        : "Spicy Lyrics";
  const upload = record(body.UploadAttribution);
  const uploader = spicyContributor(upload?.Uploader);
  const maker = spicyContributor(upload?.Maker);
  return {
    ...(source ? { source } : {}),
    provider,
    ...(uploader ? { uploader } : {}),
    ...(maker ? { maker } : {}),
  };
}

function lrcTimestamp(seconds: number): string {
  const centis = Math.max(0, Math.round(seconds * 100));
  const minutes = Math.floor(centis / 6000);
  const secs = Math.floor((centis % 6000) / 100);
  const hundredths = centis % 100;
  return `[${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(hundredths).padStart(2, "0")}]`;
}

/**
 * Richsync is the word-level shape the renderer already understands:
 * [{ ts, te, l: [{ c, o }] }]. Spicy syllable timing is in seconds and already
 * absolute, so no rebasing is needed.
 */
function spicySyllableContent(
  lines: unknown[],
): { content: string; syncLevel: "word_level" | "line_level" } | null {
  const output: Array<{ ts: number; te: number; l: Array<{ c: string; o: number }> }> = [];
  for (const rawLine of lines) {
    const line = record(rawLine);
    const lead = record(line?.Lead);
    const rawSyllables = lead?.Syllables;
    if (!Array.isArray(rawSyllables)) continue;

    const syllables: Array<{ c: string; o: number }> = [];
    let lastEnd = 0;
    for (const rawSyllable of rawSyllables) {
      const syllable = record(rawSyllable);
      const label = text(syllable?.Text);
      if (!label) continue;
      const start = timestamp(syllable?.StartTime);
      if (start === null) continue;
      const end = timestamp(syllable?.EndTime);
      if (end !== null) lastEnd = Math.max(lastEnd, end);
      // Spicy marks syllables that continue the same word. Everything else
      // gets the space the renderer would otherwise lose between words.
      const suffix = syllable?.IsPartOfWord === true ? "" : " ";
      syllables.push({ c: `${label}${suffix}`, o: start });
    }
    if (syllables.length === 0) continue;
    const last = syllables[syllables.length - 1];
    last.c = last.c.trimEnd();

    const leadStart = timestamp(lead?.StartTime);
    // Richsync treats an offset below the line start as relative, so the line
    // must begin at or before its first syllable or the timings double.
    const start =
      leadStart !== null ? Math.min(leadStart, syllables[0].o) : syllables[0].o;
    const end = timestamp(lead?.EndTime) ?? lastEnd ?? start;
    output.push({
      ts: start,
      te: Math.max(start, end),
      l: syllables,
    });
  }
  if (output.length === 0) return null;

  const hasWords = output.some((line) => line.l.length > 1);
  return {
    content: JSON.stringify(output),
    syncLevel: hasWords ? "word_level" : "line_level",
  };
}

function spicyLineContent(lines: unknown[]): string | null {
  const output: string[] = [];
  for (const rawLine of lines) {
    const line = record(rawLine);
    const label = text(line?.Text).trim();
    const start = timestamp(line?.StartTime);
    if (!label || start === null) continue;
    output.push(`${lrcTimestamp(start)}${label}`);
  }
  return output.length > 0 ? output.join("\n") : null;
}

function spicyStaticContent(lines: unknown[]): string | null {
  const output = lines
    .map((rawLine) => text(record(rawLine)?.Text).trim())
    .filter(Boolean);
  return output.length > 0 ? output.join("\n") : null;
}

async function spicyLookup(
  title: string,
  artist: string,
  durationMs: number | null,
  trackId: string,
  apiKey: string,
): Promise<ProviderResult> {
  const provider = SPICY_PROVIDER;
  const authorization = `Bearer ${apiKey.trim()}`;
  try {
    const search = new URL(`${SPICY_BASE}/v1/tracks/search`);
    search.searchParams.set("title", title);
    search.searchParams.set("artist", artist);
    if (durationMs && durationMs > 0) {
      search.searchParams.set("duration", (durationMs / 1000).toFixed(3));
    }
    const searchBody = await fetchJson(search.toString(), { authorization });
    const searchRecord = record(searchBody);
    const searchPayload = record(searchRecord?.Body) ?? searchRecord;
    const rawResults = searchPayload?.results;
    if (!Array.isArray(rawResults)) return { provider, candidate: null };

    const youtubeId = trackId.replace(/^ytmusic:/, "");
    const match = rawResults
      .map((value) => record(value))
      .find((item) => {
        if (!item) return false;
        const id = text(item.id).trim();
        if (!id) return false;
        const ids = record(item.ids);
        const sameVideo = Boolean(
          youtubeId && text(ids?.youtube).trim() === youtubeId,
        );
        if (sameVideo) return true;
        if (text(item.tier).toLowerCase() !== "exact") return false;
        const rawArtists = item.artists;
        const artists = Array.isArray(rawArtists)
          ? rawArtists.map((value) => text(value)).filter(Boolean)
          : [];
        const seconds = number(item.duration);
        return (
          titleMatches(title, text(item.title)) &&
          artistMatches(artist, artists) &&
          durationMatches(durationMs, seconds === null ? null : seconds * 1000)
        );
      });
    if (!match) return { provider, candidate: null };

    const lyricsBody = await fetchJson(
      `${SPICY_BASE}/v1/lyrics/${encodeURIComponent(text(match.id))}`,
      { authorization },
    );
    const envelope = record(lyricsBody);
    const lyrics = record(envelope?.Body) ?? envelope;
    if (!lyrics) return { provider, candidate: null };

    const type = text(lyrics.Type);
    const contentLines = Array.isArray(lyrics.Content) ? lyrics.Content : [];
    const staticLines = Array.isArray(lyrics.Lines) ? lyrics.Lines : [];
    const syllable =
      type === "Syllable" ? spicySyllableContent(contentLines) : null;
    const line = syllable ? null : spicyLineContent(contentLines);
    const staticText =
      !syllable && !line ? spicyStaticContent(staticLines) : null;

    let content: string | null = null;
    let format: "richsync" | "lrc" | "plain" = "plain";
    let contentKind: "word_synced" | "line_synced" | "plain" = "plain";
    let syncLevel: "word_level" | "line_level" | "plain" = "plain";
    if (syllable) {
      content = syllable.content;
      format = "richsync";
      contentKind = syllable.syncLevel === "word_level" ? "word_synced" : "line_synced";
      syncLevel = syllable.syncLevel;
    } else if (line) {
      content = line;
      format = "lrc";
      contentKind = "line_synced";
      syncLevel = "line_level";
    } else if (staticText) {
      content = staticText;
    }
    if (!content) return { provider, candidate: null };

    const rawArtists = match.artists;
    const matchedArtists = Array.isArray(rawArtists)
      ? rawArtists.map((value) => text(value)).filter(Boolean)
      : [artist];
    const matchedDuration = number(match.duration);
    const wordLevel = syncLevel === "word_level";
    const lineLevel = syncLevel === "line_level";
    const attribution = spicyAttribution(lyrics);
    const source = text(lyrics.source).trim() || "unknown";

    return {
      provider,
      candidate: {
        provider,
        matchedTrack: {
          title: text(match.title).trim() || title,
          artists: matchedArtists.length > 0 ? matchedArtists : [artist],
          ...(matchedDuration !== null
            ? { durationMs: Math.round(matchedDuration * 1000) }
            : durationMs !== null
              ? { durationMs }
              : {}),
        },
        lyrics: { format, content },
        contentKind,
        syncLevel,
        quality: {
          total: wordLevel ? 98 : lineLevel ? 76 : 46,
          match: 20,
          content: wordLevel ? 30 : lineLevel ? 28 : 20,
          sync: wordLevel ? 38 : lineLevel ? 20 : 0,
          source: wordLevel ? 10 : lineLevel ? 8 : 6,
          reasons: [`${SPICY_PROVIDER}:${text(lyrics.id) || trackId}`, `source:${source}`],
        },
        ...(attribution ? { attribution } : {}),
      },
    };
  } catch (error) {
    return {
      provider,
      candidate: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ---------------------------------------------------------------------------
// Muzo Data (data.kouzu.in, word-level Musixmatch/Apple syncs)
// ---------------------------------------------------------------------------

/**
 * Developer API: https://data.kouzu.in (docs at /docs). One call per track:
 * `GET /api/v1/lyrics?id=<videoId>` with the key in `X-API-Key`. Resolves the
 * canonical title/artist from InnerTube metadata itself, so an exact video id
 * match is guaranteed — no fuzzy gate needed. The key lives in the Worker
 * secret `MUZO_API_KEY`; without it the provider is skipped entirely.
 *
 * The response carries word timing only when `hasWordSync` is true (its
 * line-level fallback strips spaces from the text, which is unusable for
 * display — line timing is already covered by lrclib and the others).
 */

const MUZO_BASE = "https://data.kouzu.in";
const MUZO_PROVIDER = "muzo";

interface MuzoSyllable {
  atMs: number;
  durationMs?: number;
  text?: string;
}

interface MuzoLine {
  atMs?: number;
  durationMs?: number;
  text?: string;
  syllables?: MuzoSyllable[];
}

interface MuzoLyricsBody {
  name?: string;
  artist?: string;
  synced?: boolean;
  hasWordSync?: boolean;
  lines?: MuzoLine[];
  plain?: string;
}

function muzoSeconds(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Musixmatch RichSync shape the renderer already understands:
 * [{ ts, te, l: [{ c, o }] }]. Word tokens keep their syllable start; explicit
 * space tokens (carrying the syllable's end) keep the words readable because
 * the API's line text arrives space-stripped.
 */
function muzoRichsync(lines: MuzoLine[]): string | null {
  // Richsync timings are in seconds (the renderer multiplies by 1000); Muzo
  // reports milliseconds.
  const toSeconds = (ms: number): number => Math.round(ms) / 1000;
  const output: Array<{ ts: number; te: number; l: Array<{ c: string; o: number }> }> = [];
  for (const line of lines) {
    const startMs = muzoSeconds(line.atMs);
    const duration = muzoSeconds(line.durationMs);
    const syllables = Array.isArray(line.syllables) ? line.syllables : [];
    if (startMs === null || syllables.length === 0) continue;
    // Some Muzo lines omit durationMs; fall back to the last syllable's end
    // so the line's highlight span does not collapse to zero.
    let endMs = startMs + (duration ?? 0);
    if (endMs <= startMs) {
      const last = syllables[syllables.length - 1];
      const lastAt = muzoSeconds(last?.atMs);
      const lastDur = muzoSeconds(last?.durationMs);
      if (lastAt !== null) {
        endMs = lastAt + (lastDur ?? 0);
      }
    }
    const tokens: Array<{ c: string; o: number }> = [];
    syllables.forEach((syllable, index) => {
      const label = text(syllable.text);
      const atMs = muzoSeconds(syllable.atMs) ?? startMs;
      if (!label) return;
      tokens.push({ c: label, o: toSeconds(atMs) });
      if (index < syllables.length - 1) {
        const close = muzoSeconds(syllable.durationMs);
        tokens.push({
          c: " ",
          o: toSeconds(close !== null ? atMs + close : atMs),
        });
      }
    });
    if (tokens.length === 0) continue;
    const start = toSeconds(startMs);
    const end = toSeconds(endMs > startMs ? endMs : startMs);
    output.push({ ts: start, te: end, l: tokens });
  }
  return output.length > 0 ? JSON.stringify(output) : null;
}

async function muzoLookup(
  title: string,
  artist: string,
  durationMs: number | null,
  trackId: string,
  apiKey: string,
): Promise<ProviderResult> {
  const provider = MUZO_PROVIDER;
  const videoId = trackId.replace(/^ytmusic:/, "").trim();
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return { provider, candidate: null };
  try {
    const url = `${MUZO_BASE}/api/v1/lyrics?id=${encodeURIComponent(videoId)}`;
    const body = (await fetchJson(url, {
      "x-api-key": apiKey.trim(),
    })) as unknown;
    const lyrics = record(body) as MuzoLyricsBody | null;
    if (!lyrics || lyrics.hasWordSync !== true) return { provider, candidate: null };

    const content = muzoRichsync(Array.isArray(lyrics.lines) ? lyrics.lines : []);
    if (!content) return { provider, candidate: null };

    const matchedArtists = [text(lyrics.artist).trim() || artist];
    return {
      provider,
      candidate: {
        provider,
        matchedTrack: {
          title: text(lyrics.name).trim() || title,
          artists: matchedArtists,
          ...(durationMs !== null ? { durationMs } : {}),
        },
        lyrics: { format: "richsync", content },
        contentKind: "word_synced",
        syncLevel: "word_level",
        quality: {
          // Commercial RichSync/TTML syncs: on par with lrc_red, just under
          // Spicy's exact-tier gate.
          total: 96,
          match: 20,
          content: 30,
          sync: 36,
          source: 10,
          reasons: [`${MUZO_PROVIDER}:${videoId}`, "source:muzo-sync"],
        },
        attribution: {
          provider: "Muzo Data",
          sourceUrl: MUZO_BASE,
        },
      },
    };
  } catch (error) {
    return {
      provider,
      candidate: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ---------------------------------------------------------------------------
// LRCLIB word-level lyricsfile (structured word-timing document)
// ---------------------------------------------------------------------------

interface LrclibWordEntry {
  text: string;
  startMs: number;
  endMs: number;
}

interface LrclibLineEntry {
  text: string;
  startMs: number;
  endMs: number;
  words: LrclibWordEntry[];
}

function yamlScalar(value: string): unknown {
  const v = value.trim();
  if (
    (v.startsWith('"') && v.endsWith('"') && v.length >= 2) ||
    (v.startsWith("'") && v.endsWith("'") && v.length >= 2)
  ) {
    return v.slice(1, -1);
  }

  if (/^-?\d+(?:\.\d+)?$/.test(v)) return Number(v);
  return v;
}

function yamlKv(row: string): { key: string; value: string } | null {
  const colon = row.indexOf(":");
  if (colon <= 0) return null;
  return { key: row.slice(0, colon).trim(), value: row.slice(colon + 1).trim() };
}

/**
 * Scanner for LRCLIB's `lyricsfile` word-timing document. The format is a
 * stable YAML subset (top-level `lines:` list; every entry carries text,
 * start_ms, end_ms and a `words` list with the same three fields), so this
 * walks rows and indentation directly instead of shipping a YAML runtime.
 * Anything unexpected makes it return null — the caller falls back to the
 * line-level LRC.
 */
export function parseLrclibLyricsfile(raw: string): {
  lines: LrclibLineEntry[];
} | null {
  const rows = raw.replace(/\r/g, "").split("\n");
  const start = rows.findIndex((row) => row.trim() === "lines:");
  if (start === -1) return null;
  const listIndent = rows[start].length - rows[start].trimStart().length;

  const lines: LrclibLineEntry[] = [];
  let i = start + 1;

  while (i < rows.length) {
    const row = rows[i];
    if (!row.trim()) {
      i += 1;
      continue;
    }
    const indent = row.length - row.trimStart().length;
    const trimmed = row.trim();

    if (indent < listIndent || (indent === listIndent && !trimmed.startsWith("- "))) {
      break; // left the lines block
    }
    if (indent > listIndent || !trimmed.startsWith("- ")) {
      return null; // unexpected shape
    }

    const inline = yamlKv(trimmed.slice(2));
    i += 1;
    let text = inline && inline.key === "text" ? String(yamlScalar(inline.value)) : "";
    let startMs: number | null = null;
    let endMs: number | null = null;
    let words: LrclibWordEntry[] | null = null;
    let wordText = "";
    let wordStart: number | null = null;
    let wordEndMs: number | null = null;
    let inWords = false;

    const flushWord = () => {
      if (inWords && wordText && wordStart !== null && wordEndMs !== null) {
        (words ??= []).push({
          text: wordText,
          startMs: wordStart,
          endMs: wordEndMs,
        });
      }
      wordText = "";
      wordStart = null;
      wordEndMs = null;
    };

    while (i < rows.length) {
      const fieldRow = rows[i];
      if (!fieldRow.trim()) {
        i += 1;
        continue;
      }
      const fieldIndent = fieldRow.length - fieldRow.trimStart().length;
      const fieldTrim = fieldRow.trim();
      if (fieldIndent <= listIndent) {
        if (fieldIndent === listIndent && fieldTrim.startsWith("- ")) break;
        break;
      }

      if (fieldTrim.startsWith("- ")) {
        // a word entry begins: "- text: \"I \""
        flushWord();
        const kv = yamlKv(fieldTrim.slice(2));
        if (kv && kv.key === "text") {
          const scalar = yamlScalar(kv.value);
          if (typeof scalar === "string") wordText = scalar;
        } else {
          return null;
        }
      } else {
        const kv = yamlKv(fieldTrim);
        if (!kv) return null;
        const scalar = yamlScalar(kv.value);
        switch (kv.key) {
          case "start_ms":
          case "end_ms": {
            if (typeof scalar !== "number") return null;
            if (kv.key === "start_ms") {
              if (inWords) wordStart = scalar;
              else startMs = scalar;
            } else if (inWords) {
              wordEndMs = scalar;
            } else {
              endMs = scalar;
            }
            break;
          }
          case "words":
            if (kv.value === "") {
              inWords = true;
            } else {
              return null;
            }
            break;
          case "text":
            if (!inWords) {
              const scalarText = yamlScalar(kv.value);
              if (typeof scalarText === "string") text = scalarText;
            }
            break;
          default:
            break; // ignore unknown fields (duration_ms, etc.)
        }
      }
      i += 1;
    }
    // last pending word of the entry
    flushWord();

    if (startMs === null || endMs === null) return null;
    lines.push({ text, startMs, endMs, words: words ?? [] });
  }

  if (lines.length === 0) return null;
  return { lines };
}

/**
 * Converts a parsed lyricsfile into the richsync JSON the player already
 * consumes for Musixmatch word sync (ts/te in seconds, per-word `o` as an
 * absolute second offset >= line start).
 */
export function lrclibRichsyncFromLyricsfile(raw: string): string | null {
  const parsed = parseLrclibLyricsfile(raw);
  if (!parsed) return null;
  const out = parsed.lines.map((line) => ({
    ts: Math.round(line.startMs) / 1000,
    te: Math.round(line.endMs) / 1000,
    l: line.words.length
      ? line.words.map((word) => ({
          c: word.text,
          o: Math.round(word.startMs) / 1000,
        }))
      : [{ c: line.text }],
  }));
  return JSON.stringify(out);
}

// ---------------------------------------------------------------------------
// lrc.red (community word/line-timed TTML)
// ---------------------------------------------------------------------------

/**
 * Free API, two conditions (https://lrc.red/api): an identifying User-Agent
 * naming the app with a link/contact, and a visible credit + link back where
 * the data is shown (satisfied through `attribution.sourceUrl`). The UA can be
 * pointed at a real contact address via the `LRCRED_USER_AGENT` env var.
 */

const LRCRED_BASE = "https://lrc.red";
const LRCRED_PROVIDER = "lrc_red";
const LRCRED_DEFAULT_UA =
  "Neritium/1.2 (+https://github.com/Neritium/neritium; contact: open a GitHub issue)";

function lrcRedSeconds(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function lrcRedTimestamp(seconds: number): string {
  const centis = Math.max(0, Math.round(seconds * 100));
  const minutes = Math.floor(centis / 6000);
  const secs = Math.floor((centis % 6000) / 100);
  const hundredths = centis % 100;
  return `[${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(hundredths).padStart(2, "0")}]`;
}

/** Strips tags from TTML text between word spans (separators, metadata). */
function lrcRedGapText(raw: string): string {
  const text = decodeHtml(
    raw
      .replace(/<[^>]*>/g, "")
      .replace(/\s+/g, " "),
  );
  return text.trim().length > 0 ? text : "";
}

interface LrcRedParseResult {
  richsync: string | null;
  lrc: string | null;
}

/**
 * Parses lrc.red's TTML into either a richsync payload (word-timed spans,
 * `{ ts, te, l: [{ c, o }] }` with absolute seconds, the shape the renderer
 * already understands) or plain LRC when the document is only line-timed.
 */
function parseLrcRedTtml(xml: string): LrcRedParseResult {
  const richLines: Array<{ ts: number; te: number; l: Array<{ c: string; o: number }> }> = [];
  const lrcLines: string[] = [];
  let wordTimed = false;

  const paragraphRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
  let paragraph: RegExpExecArray | null;
  while ((paragraph = paragraphRe.exec(xml)) !== null) {
    const attrs = paragraph[1] ?? "";
    const body = paragraph[2] ?? "";
    const begin = lrcRedSeconds(/\bbegin="([\d.]+)"/.exec(attrs)?.[1]);
    const end = lrcRedSeconds(/\bend="([\d.]+)"/.exec(attrs)?.[1]);
    if (begin === null) continue;

    const parts: Array<{ c: string; o: number }> = [];
    let wordTimingsPresent = false;
    let lastEnd = begin;
    const spanRe = /<span\b([^>]*)>([\s\S]*?)<\/span>/g;
    let cursor = 0;
    let span: RegExpExecArray | null;
    while ((span = spanRe.exec(body)) !== null) {
      const gap = lrcRedGapText(body.slice(cursor, span.index));
      if (gap) {
        // Separator text has no timing of its own; carry the previous span's
        // end so the client merges it into the preceding word.
        parts.push({ c: gap, o: Math.min(lastEnd, end ?? lastEnd) });
      }
      const spanAttrs = span[1] ?? "";
      const spanBegin = lrcRedSeconds(/\bbegin="([\d.]+)"/.exec(spanAttrs)?.[1]);
      const spanEnd = lrcRedSeconds(/\bend="([\d.]+)"/.exec(spanAttrs)?.[1]);
      const label = decodeHtml(span[2] ?? "").replace(/\s+/g, " ").trim();
      if (!label) {
        cursor = span.index + span[0].length;
        continue;
      }
      if (spanBegin !== null) {
        parts.push({ c: label, o: spanBegin });
        if (spanEnd !== null) lastEnd = spanEnd;
        wordTimingsPresent = true;
      } else {
        parts.push({ c: label, o: begin });
      }
      cursor = span.index + span[0].length;
    }
    const tail = lrcRedGapText(body.slice(cursor));
    if (tail) parts.push({ c: tail, o: lastEnd });
    if (parts.length === 0) continue;

    const lineEnd = end ?? lastEnd;
    if (wordTimingsPresent) {
      wordTimed = true;
      richLines.push({
        ts: begin,
        te: lineEnd,
        l: parts.map((part) => ({ c: part.c, o: part.o })),
      });
    } else {
      lrcLines.push(
        `${lrcTimestamp(begin)}${parts.map((part) => part.c).join("")}`,
      );
    }
  }

  if (wordTimed && richLines.length > 0) {
    return { richsync: JSON.stringify(richLines), lrc: null };
  }
  if (lrcLines.length > 0) {
    return { richsync: null, lrc: lrcLines.join("\n") };
  }
  return { richsync: null, lrc: null };
}

async function lrcRedLookup(
  title: string,
  artist: string,
  durationMs: number | null,
  trackId: string,
  userAgent: string,
): Promise<ProviderResult> {
  const provider = LRCRED_PROVIDER;
  const headers = { "user-agent": userAgent, "x-client-id": userAgent };
  try {
    const search = new URL(`${LRCRED_BASE}/search.json`);
    search.searchParams.set("q", `${title} ${artist}`.trim());
    const searchBody = await fetchJson(search.toString(), headers);
    const hits = record(searchBody)?.hits;
    if (!Array.isArray(hits)) return { provider, candidate: null };

    // Word timings are painted per version; a live/remix with the same name
    // must never carry this recording's lyrics. Keep the tolerance tighter
    // than the generic 20 s match.
    const match = hits
      .map((value) => record(value))
      .find((item) => {
        if (!item || !text(item.isrc).trim()) return false;
        const seconds = lrcRedSeconds(item.duration);
        if (
          durationMs !== null &&
          seconds !== null &&
          Math.abs(durationMs - seconds * 1000) > 6_000
        ) {
          return false;
        }
        return (
          titleMatches(title, text(item.title)) &&
          artistMatches(artist, [text(item.artist)])
        );
      });
    if (!match) return { provider, candidate: null };

    const isrc = text(match.isrc).trim();
    const ttml = await fetchText(
      `${LRCRED_BASE}/s/${encodeURIComponent(isrc)}.ttml`,
      headers,
    );
    if (!ttml) return { provider, candidate: null };

    const parsed = parseLrcRedTtml(ttml);
    const wordLevel = Boolean(parsed.richsync);
    const lineLevel = Boolean(parsed.lrc);
    if (!wordLevel && !lineLevel) return { provider, candidate: null };

    const matchedSeconds = lrcRedSeconds(match.duration);
    const matchedArtists = [text(match.artist).trim() || artist];

    return {
      provider,
      candidate: {
        provider,
        matchedTrack: {
          title: text(match.title).trim() || title,
          artists: matchedArtists,
          ...(matchedSeconds !== null
            ? { durationMs: Math.round(matchedSeconds * 1000) }
            : durationMs !== null
              ? { durationMs }
              : {}),
        },
        lyrics: {
          format: wordLevel ? "richsync" : "lrc",
          content: wordLevel ? parsed.richsync! : parsed.lrc!,
        },
        contentKind: wordLevel ? "word_synced" : "line_synced",
        syncLevel: wordLevel ? "word_level" : "line_level",
        quality: {
          total: wordLevel ? 96 : 74,
          match: 20,
          content: wordLevel ? 30 : 28,
          sync: wordLevel ? 36 : 20,
          // Slightly below Spicy (its exact-tier gate is stricter) so both
          // serving a word sync still prefers Spicy.
          source: wordLevel ? 10 : 6,
          reasons: [`${LRCRED_PROVIDER}:${isrc}`],
        },
        attribution: {
          provider: "lrc.red",
          sourceUrl: `${LRCRED_BASE}/s/${encodeURIComponent(isrc)}`,
        },
      },
    };
  } catch (error) {
    return {
      provider,
      candidate: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ---------------------------------------------------------------------------
// LyricFind (licensed catalog, plain + line-synced)
// ---------------------------------------------------------------------------

/**
 * Commercially licensed catalog (https://www.lyricfind.com) served through the
 * Catalog 3 API. Two steps: a catalog match to a track id, then the lyric
 * display call, which returns plain text and — when the track has one — an
 * LRC line sync. The key lives in the `LYRICFIND_API_KEY` secret; without it
 * the provider is skipped entirely rather than erroring in the stream.
 * The display call requires `userip`/`useragent` so the provider can meter
 * usage per its terms; the caller passes the client's IP through.
 */

function lyricFindLrcFromLines(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null;
  const lines: string[] = [];
  for (const entry of raw) {
    const line = record(entry);
    if (!line) continue;
    const content = text(line.line).trim();
    if (!content) continue;
    const stamp = text(line.lrcTimestamp).trim();
    if (!stamp) continue;
    lines.push(`${stamp.startsWith("[") ? stamp : `[${stamp}]`}${content}`);
  }
  return lines.length >= 4 ? lines.join("\n") : null;
}

async function lyricFindLookup(
  title: string,
  artist: string,
  durationMs: number | null,
  trackId: string,
  apiKey: string,
  userIp?: string,
): Promise<ProviderResult> {
  const provider = "lyricfind";
  try {
    const matchUrl =
      `https://api.lyricfind.com/catalog/3/match?apikey=${encodeURIComponent(apiKey)}` +
      `&reqtype=track&limit=5&track=${encodeURIComponent(title)}` +
      `&artist=${encodeURIComponent(artist)}`;
    const matchBody = record(await fetchJson(matchUrl));
    if (!matchBody || matchBody.error) return { provider, candidate: null };
    const tracks = record(record(matchBody.search)?.data)?.tracks;
    if (!Array.isArray(tracks)) return { provider, candidate: null };

    // Best-scoring hit whose duration fits, preferring ones with an LRC.
    type LyricFindHit = {
      trackId?: unknown;
      title?: unknown;
      artistName?: unknown;
      duration?: unknown;
      score?: unknown;
      has_lrc?: unknown;
      instrumental?: unknown;
      viewable?: unknown;
    };
    const parsed = tracks
      .map((hit) => record(hit) as LyricFindHit | null)
      .filter((hit): hit is LyricFindHit => Boolean(hit))
      .filter((hit) => text(hit.trackId) && hit.instrumental !== true && hit.viewable !== false);
    const scoreOf = (hit: LyricFindHit): number => {
      const score = Number(hit.score);
      return Number.isFinite(score) ? score : 0;
    };
    const durationOf = (hit: LyricFindHit): number => {
      const seconds = Number(hit.duration);
      return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
    };
    const fits = (hit: LyricFindHit): boolean => {
      const hitMs = durationOf(hit);
      return !durationMs || !hitMs || Math.abs(hitMs - durationMs) <= 8_000;
    };
    parsed.sort(
      (a, b) =>
        Number(b.has_lrc === true) - Number(a.has_lrc === true) ||
        scoreOf(b) - scoreOf(a),
    );
    const chosen = parsed.find(fits) ?? parsed[0];
    if (!chosen) return { provider, candidate: null };

    const lyricUrl =
      `https://api.lyricfind.com/catalog/3/lyric?apikey=${encodeURIComponent(apiKey)}` +
      `&reqtype=track&txtU=1&lrcU=1&lrcV=1&trackid=${encodeURIComponent(text(chosen.trackId))}` +
      (userIp ? `&userip=${encodeURIComponent(userIp)}` : "");
    const lyricBody = record(await fetchJson(lyricUrl, { "user-agent": USER_AGENT }));
    if (!lyricBody || lyricBody.error) return { provider, candidate: null };
    const track = record(lyricBody.track);
    if (!track || track.instrumental === true || track.viewable === false) {
      return { provider, candidate: null };
    }

    const lrc = lyricFindLrcFromLines(record(track.lrc)?.lyrics);
    const plain = text(record(track.lyrics)?.lyrics).trim();
    const content = lrc ?? plain;
    if (content.length < 20) return { provider, candidate: null };

    return {
      provider,
      candidate: makeCandidate({
        provider,
        trackId,
        title,
        artist,
        matchedTitle: text(track.title) || title,
        matchedArtists: [text(track.artistName) || artist].filter(Boolean),
        durationMs,
        content,
        synced: Boolean(lrc),
        sourceScore: 8,
      }),
    };
  } catch (error) {
    return {
      provider,
      candidate: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ---------------------------------------------------------------------------
// NetEase Cloud Music
// ---------------------------------------------------------------------------

interface NeteaseSong {
  id?: number | string;
  name?: string;
  artists?: { name?: string }[];
  ar?: { name?: string }[];
  duration?: number;
  dt?: number;
}

async function neteaseLookup(
  title: string,
  artist: string,
  durationMs: number | null,
  trackId: string,
): Promise<ProviderResult> {
  const provider = "netease";
  try {
    const search = new URL("https://music.163.com/api/search/get");
    search.searchParams.set("s", `${title} ${artist}`.trim());
    search.searchParams.set("type", "1");
    search.searchParams.set("offset", "0");
    search.searchParams.set("limit", "10");
    search.searchParams.set("total", "true");
    const searchBody = await fetchJson(search.toString(), {
      referer: "https://music.163.com/",
      origin: "https://music.163.com",
    });
    const result = record(record(searchBody)?.result);
    const rawSongs = result?.songs;
    if (!Array.isArray(rawSongs)) return { provider, candidate: null };

    const songs = rawSongs
      .map((value) => record(value) as NeteaseSong | null)
      .filter((song): song is NeteaseSong => Boolean(song && song.id));
    songs.sort((a, b) => {
      const aArtists = (a.artists ?? a.ar ?? []).map((item) => item.name ?? "");
      const bArtists = (b.artists ?? b.ar ?? []).map((item) => item.name ?? "");
      const aScore =
        (titleMatches(title, a.name ?? "") ? 2 : 0) +
        (artistMatches(artist, aArtists) ? 1 : 0);
      const bScore =
        (titleMatches(title, b.name ?? "") ? 2 : 0) +
        (artistMatches(artist, bArtists) ? 1 : 0);
      return bScore - aScore;
    });

    for (const song of songs.slice(0, 3)) {
      if (!titleMatches(title, song.name ?? "")) continue;
      const songArtists = (song.artists ?? song.ar ?? [])
        .map((item) => item.name ?? "")
        .filter(Boolean);
      if (!artistMatches(artist, songArtists)) continue;
      const songDuration = number(song.duration) ?? number(song.dt) ?? null;
      if (!durationMatches(durationMs, songDuration)) continue;

      const lyricUrl = new URL("https://music.163.com/api/song/lyric");
      lyricUrl.searchParams.set("id", String(song.id));
      lyricUrl.searchParams.set("lv", "1");
      lyricUrl.searchParams.set("kv", "1");
      lyricUrl.searchParams.set("tv", "-1");
      const lyricBody = await fetchJson(lyricUrl.toString(), {
        referer: "https://music.163.com/",
        origin: "https://music.163.com",
      });
      const lyricRecord = record(lyricBody);
      const lrc = record(lyricRecord?.lrc)?.lyric;
      const content = text(lrc).trim();
      if (!content) continue;

      const candidate = makeCandidate({
        provider,
        trackId,
        title,
        artist,
        matchedTitle: song.name ?? title,
        matchedArtists: songArtists,
        durationMs: songDuration,
        content,
        synced: true,
        sourceScore: 5,
      });
      return { provider, candidate };
    }

    return { provider, candidate: null };
  } catch (error) {
    return {
      provider,
      candidate: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ---------------------------------------------------------------------------
// Kugou
// ---------------------------------------------------------------------------

interface KugouCandidate {
  id?: string | number;
  accesskey?: string;
  song?: string;
  songname?: string;
  singer?: string;
  singername?: string;
  duration?: number;
  score?: number;
}

async function kugouLookup(
  title: string,
  artist: string,
  durationMs: number | null,
  trackId: string,
): Promise<ProviderResult> {
  const provider = "kugou";
  try {
    const search = new URL("https://krcs.kugou.com/search");
    search.searchParams.set("ver", "1");
    search.searchParams.set("man", "yes");
    search.searchParams.set("client", "mobi");
    // Kugou's matcher is order-sensitive: artist-first finds recordings that
    // title-first misses (e.g. "Adele Hello" vs "Hello Adele").
    search.searchParams.set("keyword", `${artist} ${title}`.trim());
    if (durationMs && durationMs > 0) {
      search.searchParams.set("duration", String(Math.round(durationMs)));
    }
    search.searchParams.set("hash", "");
    const searchBody = await fetchJson(search.toString(), {
      referer: "https://www.kugou.com/",
      origin: "https://www.kugou.com",
    });
    const rawCandidates =
      record(searchBody)?.candidates ?? record(record(searchBody)?.data)?.candidates;
    if (!Array.isArray(rawCandidates)) return { provider, candidate: null };

    const candidates = rawCandidates
      .map((value) => record(value) as KugouCandidate | null)
      .filter(
        (candidate): candidate is KugouCandidate =>
          Boolean(candidate && candidate.id && candidate.accesskey),
      );
    candidates.sort(
      (a, b) => (Number(b.score) || 0) - (Number(a.score) || 0),
    );

    for (const candidate of candidates.slice(0, 3)) {
      const candidateTitle = candidate.song ?? candidate.songname ?? "";
      const candidateArtist = candidate.singer ?? candidate.singername ?? "";
      if (!titleMatches(title, candidateTitle)) continue;
      if (!artistMatches(artist, [candidateArtist])) continue;
      const rawDuration = number(candidate.duration);
      const candidateDuration =
        rawDuration && rawDuration > 10_000
          ? rawDuration
          : rawDuration
            ? rawDuration * 1000
            : null;
      if (!durationMatches(durationMs, candidateDuration)) continue;

      const download = new URL("https://krcs.kugou.com/download");
      download.searchParams.set("ver", "1");
      download.searchParams.set("client", "mobi");
      download.searchParams.set("id", String(candidate.id));
      download.searchParams.set("accesskey", String(candidate.accesskey));
      download.searchParams.set("fmt", "lrc");
      download.searchParams.set("charset", "utf8");
      const downloadBody = await fetchJson(download.toString(), {
        referer: "https://www.kugou.com/",
        origin: "https://www.kugou.com",
      });
      const downloadRecord = record(downloadBody);
      let content = text(downloadRecord?.content).trim();
      if (!content) continue;
      if (!content.includes("[")) {
        const decoded = decodeBase64(content);
        if (!decoded) continue;
        content = decoded.trim();
      }
      if (/^(?:krc1|\[KRC\])/i.test(content) || content.includes("\u0000")) {
        continue;
      }

      return {
        provider,
        candidate: makeCandidate({
          provider,
          trackId,
          title,
          artist,
          matchedTitle: candidateTitle || title,
          matchedArtists: candidateArtist ? [candidateArtist] : [artist],
          durationMs: candidateDuration,
          content,
          synced: isSynced(content),
          sourceScore: 6,
        }),
      };
    }

    return { provider, candidate: null };
  } catch (error) {
    return {
      provider,
      candidate: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ---------------------------------------------------------------------------
// Lyrics.ovh (plain text)
// ---------------------------------------------------------------------------

async function lyricsOvhLookup(
  title: string,
  artist: string,
  trackId: string,
): Promise<ProviderResult> {
  const provider = "lyricsovh";
  try {
    const attempts = title.includes("(")
      ? [title, title.replace(/\s*\([^)]*\)\s*/g, " ").trim()]
      : [title];
    for (const attempt of attempts) {
      const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(attempt)}`;
      const body = await fetchJson(url);
      const content = text(record(body)?.lyrics).trim();
      if (content.length < 20) continue;
      return {
        provider,
        candidate: makeCandidate({
          provider,
          trackId,
          title,
          artist,
          matchedTitle: attempt,
          matchedArtists: [artist],
          durationMs: null,
          content,
          synced: false,
          sourceScore: 3,
        }),
      };
    }
    return { provider, candidate: null };
  } catch (error) {
    return {
      provider,
      candidate: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ---------------------------------------------------------------------------
// YouTube Music (plain descriptions)
// ---------------------------------------------------------------------------

const YTM_CLIENT = {
  clientName: "WEB_REMIX",
  clientVersion: "1.20261117.06.00",
  hl: "en",
  gl: "US",
};

function collectText(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) collectText(entry, out);
  } else if (value && typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectText(entry, out);
    }
  }
}

function findLyricsBrowseId(value: unknown): string | null {
  let found: string | null = null;
  const visit = (node: unknown): void => {
    if (found || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const entry of node) {
        visit(entry);
        if (found) return;
      }
      return;
    }
    const recordNode = node as Record<string, unknown>;
    const endpoint = recordNode.browseEndpoint as
      | {
          browseId?: unknown;
          browseEndpointContextSupportedConfigs?: {
            browseEndpointContextMusicConfig?: { pageType?: unknown };
          };
        }
      | undefined;
    const pageType =
      endpoint?.browseEndpointContextSupportedConfigs
        ?.browseEndpointContextMusicConfig?.pageType;
    if (
      pageType === "MUSIC_PAGE_TYPE_TRACK_LYRICS" &&
      typeof endpoint?.browseId === "string"
    ) {
      found = endpoint.browseId;
      return;
    }
    for (const entry of Object.values(recordNode)) visit(entry);
  };
  visit(value);
  return found;
}

function extractYtMusicLyrics(value: unknown): string | null {
  let best: string | null = null;
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry);
      return;
    }
    const recordNode = node as Record<string, unknown>;
    const shelf = recordNode.musicDescriptionShelfRenderer as
      | { description?: unknown }
      | undefined;
    if (shelf?.description) {
      const parts: string[] = [];
      collectText(shelf.description, parts);
      const textValue = parts
        .join("")
        .replace(/\r\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      if (textValue.length >= 20 && (!best || textValue.length > best.length)) {
        best = textValue;
      }
    }
    for (const entry of Object.values(recordNode)) visit(entry);
  };
  visit(value);
  return best;
}

async function ytMusicLookup(
  title: string,
  artist: string,
  trackId: string,
): Promise<ProviderResult> {
  const provider = "ytmusic";
  const videoId = trackId.startsWith("ytmusic:")
    ? trackId.slice("ytmusic:".length)
    : trackId;
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
    return { provider, candidate: null };
  }
  try {
    const context = { client: YTM_CLIENT };
    const next = await postJson(
      "https://www.youtube.com/youtubei/v1/next?prettyPrint=false",
      { context, videoId },
      {
        origin: "https://music.youtube.com",
        referer: "https://music.youtube.com/",
      },
    );
    const browseId = findLyricsBrowseId(next);
    const browserPayload = browseId
      ? await postJson(
          "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false",
          { context, browseId },
          {
            origin: "https://music.youtube.com",
            referer: "https://music.youtube.com/",
          },
        )
      : next;
    const content = extractYtMusicLyrics(browserPayload);
    if (!content) return { provider, candidate: null };
    return {
      provider,
      candidate: makeCandidate({
        provider,
        trackId,
        title,
        artist,
        matchedTitle: title,
        matchedArtists: [artist],
        durationMs: null,
        content,
        synced: false,
        sourceScore: 4,
      }),
    };
  } catch (error) {
    return {
      provider,
      candidate: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}


// ---------------------------------------------------------------------------
// JioSaavn (plain text, Indian and licensed catalogue)
// ---------------------------------------------------------------------------

interface JioSaavnLyricsSong {
  id?: string;
  title?: string;
  subtitle?: string;
  more_info?: {
    duration?: string;
    has_lyrics?: boolean | string;
    lyrics_snippet?: string;
    artistMap?: {
      primary_artists?: { name?: string }[];
      featured_artists?: { name?: string }[];
    };
  };
}

function jioSaavnArtists(song: JioSaavnLyricsSong): string[] {
  const info = song.more_info;
  const mapped = [
    ...(info?.artistMap?.primary_artists ?? []),
    ...(info?.artistMap?.featured_artists ?? []),
  ]
    .map((artist) => text(artist.name).trim())
    .filter(Boolean);
  if (mapped.length > 0) return mapped;
  return text(song.subtitle)
    .split(" - ")[0]
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}

function jioSaavnHasLyrics(song: JioSaavnLyricsSong): boolean {
  const value = song.more_info?.has_lyrics;
  return value === true || value === "true" || text(song.more_info?.lyrics_snippet).trim().length > 0;
}

async function jioSaavnLookup(
  title: string,
  artist: string,
  durationMs: number | null,
  trackId: string,
): Promise<ProviderResult> {
  const provider = "jiosaavn";
  try {
    const search = new URL("https://www.jiosaavn.com/api.php");
    search.searchParams.set("__call", "search.getResults");
    search.searchParams.set("q", `${artist} ${title}`.trim());
    search.searchParams.set("_format", "json");
    search.searchParams.set("_marker", "0");
    search.searchParams.set("api_version", "4");
    search.searchParams.set("ctx", "web6dot0");
    search.searchParams.set("n", "12");
    search.searchParams.set("p", "1");
    const searchBody = await fetchJson(search.toString(), {
      referer: "https://www.jiosaavn.com/",
      origin: "https://www.jiosaavn.com",
    });
    const results = record(searchBody)?.results;
    if (!Array.isArray(results)) return { provider, candidate: null };

    const songs = results
      .map((value) => record(value) as JioSaavnLyricsSong | null)
      .filter(
        (song): song is JioSaavnLyricsSong =>
          Boolean(song && song.id && song.title && jioSaavnHasLyrics(song)),
      );
    songs.sort((a, b) => {
      const aArtists = jioSaavnArtists(a);
      const bArtists = jioSaavnArtists(b);
      const aScore =
        (titleMatches(title, a.title ?? "") ? 2 : 0) +
        (artistMatches(artist, aArtists) ? 1 : 0);
      const bScore =
        (titleMatches(title, b.title ?? "") ? 2 : 0) +
        (artistMatches(artist, bArtists) ? 1 : 0);
      return bScore - aScore;
    });

    for (const song of songs.slice(0, 3)) {
      if (!titleMatches(title, song.title ?? "")) continue;
      const songArtists = jioSaavnArtists(song);
      if (!artistMatches(artist, songArtists)) continue;
      const rawDuration = number(song.more_info?.duration);
      const songDuration = rawDuration ? rawDuration * 1000 : null;
      if (!durationMatches(durationMs, songDuration)) continue;

      const lyrics = new URL("https://www.jiosaavn.com/api.php");
      lyrics.searchParams.set("__call", "lyrics.getLyrics");
      lyrics.searchParams.set("lyrics_id", String(song.id));
      lyrics.searchParams.set("api_version", "4");
      lyrics.searchParams.set("ctx", "web6dot0");
      lyrics.searchParams.set("_format", "json");
      const lyricsBody = await fetchJson(lyrics.toString(), {
        referer: "https://www.jiosaavn.com/",
        origin: "https://www.jiosaavn.com",
      });
      const content = text(record(lyricsBody)?.lyrics).trim();
      if (content.length < 20) continue;

      return {
        provider,
        candidate: makeCandidate({
          provider,
          trackId,
          title,
          artist,
          matchedTitle: text(song.title) || title,
          matchedArtists: songArtists,
          durationMs: songDuration,
          content,
          synced: isSynced(content),
          sourceScore: 5,
        }),
      };
    }

    return { provider, candidate: null };
  } catch (error) {
    return {
      provider,
      candidate: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface ExtraLyricsOptions {
  /** Spicy Lyrics developer key; the provider is skipped when absent. */
  spicyLyricsKey?: string;
  /** Muzo Data key; the provider is skipped when absent. */
  muzoApiKey?: string;
  /** Identifying User-Agent for lrc.red; falls back to a sensible default. */
  lrcRedUserAgent?: string;
  /** LyricFind catalog key; the provider is skipped when absent. */
  lyricFindKey?: string;
  /** Client IP forwarded to LyricFind's display call for usage metering. */
  lyricFindUserIp?: string;
}

export async function lookupExtraLyrics(
  title: string,
  artist: string,
  durationMs: number | null,
  trackId: string,
  options: ExtraLyricsOptions = {},
): Promise<ProviderResult[]> {
  const spicyKey = options.spicyLyricsKey?.trim();
  const muzoKey = options.muzoApiKey?.trim();
  const lrcRedUa = options.lrcRedUserAgent?.trim() || LRCRED_DEFAULT_UA;
  const lyricFindKey = options.lyricFindKey?.trim();
  const lyricFindIp = options.lyricFindUserIp?.trim() || undefined;
  return Promise.all([
    ...(spicyKey
      ? [spicyLookup(title, artist, durationMs, trackId, spicyKey)]
      : []),
    ...(muzoKey
      ? [muzoLookup(title, artist, durationMs, trackId, muzoKey)]
      : []),
    ...(lyricFindKey
      ? [lyricFindLookup(title, artist, durationMs, trackId, lyricFindKey, lyricFindIp)]
      : []),
    lrcRedLookup(title, artist, durationMs, trackId, lrcRedUa),
    neteaseLookup(title, artist, durationMs, trackId),
    kugouLookup(title, artist, durationMs, trackId),
    lyricsOvhLookup(title, artist, trackId),
    jioSaavnLookup(title, artist, durationMs, trackId),
    ytMusicLookup(title, artist, trackId),
  ]);
}
