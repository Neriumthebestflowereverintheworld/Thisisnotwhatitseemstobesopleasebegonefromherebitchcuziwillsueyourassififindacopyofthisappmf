import { getAndroidBridge, onNativeEvent } from "@/platform";
import { log } from "@/shared/utils/logger";
import type { Track } from "@/shared/types";
import { getCachedStream, resolvePlaybackStream } from "./playbackSource";
import { convertToWav } from "./wavConvert";
import { isLosslessStream } from "./wav";

/**
 * Explicit "save this song to disk" path.
 *
 * Playback itself never stores audio (streaming only — see AUTO_CACHE_AUDIO in
 * the runtimes), so a song file is written only when the user presses the
 * Download action. The download asks for the lossless master first; when the
 * backend does not have one, the resolver's best lossy stream is still written
 * as a WAV so the file format is predictable.
 *
 * Android and iOS transcode natively into the public Downloads folder. Web and
 * Electron decode with Web Audio and save through an anchor download.
 */

export interface DownloadResult {
  success: boolean;
  /** Content URI / path the file was written to (native only). */
  filePath?: string;
  error?: string;
  /** True when the source stream was FLAC/ALAC/WAV/PCM, not a lossy codec. */
  lossless?: boolean;
  sourceMimeType?: string;
  sourceCodec?: string;
}

interface NativeDownloadPayload {
  id?: string;
  success?: boolean;
  filePath?: string;
  error?: string;
}

const NATIVE_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
/** Reuse an already-resolved lossless stream only while it is comfortably valid. */
const STREAM_FRESHNESS_MARGIN_MS = 15_000;

export function downloadFileName(track: Track): string {
  const base = `${track.title}${track.artists ? ` - ${track.artists}` : ""}`
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return `${base || "neritium-track"}.wav`;
}

function makeRequestId(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `dl_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

async function saveWavOnNative(
  url: string,
  filename: string,
): Promise<DownloadResult> {
  const bridge = getAndroidBridge();
  if (!bridge?.downloadAudioWav) {
    return {
      success: false,
      error: "This build cannot save WAV files. Update Neritium and try again.",
    };
  }
  const id = makeRequestId();
  return new Promise<DownloadResult>((resolve) => {
    let settled = false;
    const finish = (result: DownloadResult) => {
      if (settled) return;
      settled = true;
      off();
      clearTimeout(timer);
      resolve(result);
    };
    const off = onNativeEvent("audioDownload", (event) => {
      const payload = event as NativeDownloadPayload;
      if (!payload || payload.id !== id) return;
      if (payload.success) {
        finish({ success: true, filePath: payload.filePath });
      } else {
        finish({ success: false, error: payload.error || "Could not save file" });
      }
    });
    const timer = setTimeout(
      () => finish({ success: false, error: "Download timed out" }),
      NATIVE_DOWNLOAD_TIMEOUT_MS,
    );
    try {
      bridge.downloadAudioWav!(id, url, filename);
    } catch (error) {
      finish({ success: false, error: error instanceof Error ? error.message : String(error) });
    }
  });
}

async function saveWavViaBrowser(url: string, filename: string): Promise<DownloadResult> {
  try {
    const response = await fetch(url);
    if (!response.ok) {
      return { success: false, error: `Download failed (HTTP ${response.status})` };
    }
    const wav = await convertToWav(await response.blob());
    const objectUrl = URL.createObjectURL(wav);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 5_000);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Resolves the current playable stream for `track` at the lossless tier and
 * saves it as a WAV file. Never called implicitly — only from the explicit
 * Download action. A lossy fallback is reported in `lossless` so the UI can
 * tell the user the master was unavailable.
 */
export async function downloadTrack(
  track: Track,
  signal?: AbortSignal,
): Promise<DownloadResult> {
  log("cyan", "download", `resolving lossless source for "${track.title}"`);
  const cached = getCachedStream(track.id, "lossless");
  const cachedIsFresh =
    cached !== null &&
    (cached.expiresAtMs === null || Date.now() < cached.expiresAtMs - STREAM_FRESHNESS_MARGIN_MS);
  const stream =
    cachedIsFresh && cached
      ? cached
      : await resolvePlaybackStream(track, signal, "playback", "lossless");
  const filename = downloadFileName(track);

  const bridge = getAndroidBridge();
  const result = bridge
    ? await saveWavOnNative(stream.url, filename)
    : await saveWavViaBrowser(stream.url, filename);

  const lossless = isLosslessStream(stream);
  const enriched: DownloadResult = {
    ...result,
    lossless,
    sourceMimeType: stream.mimeType,
    sourceCodec: stream.codec,
  };

  log(
    result.success ? "green" : "red",
    "download",
    result.success
      ? `saved ${filename}${result.filePath ? ` → ${result.filePath}` : ""} (${
          lossless ? "lossless" : `lossy ${stream.codec ?? stream.mimeType}`
        } source)`
      : `download failed for ${track.title}: ${result.error}`,
  );
  return enriched;
}
