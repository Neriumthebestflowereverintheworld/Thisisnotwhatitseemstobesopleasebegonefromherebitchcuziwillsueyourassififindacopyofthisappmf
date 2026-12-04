import type { Innertube } from "youtubei.js/web";
import { platformFetch } from "@/platform/http";
import { getClientVisitorData } from "@/shared/api/visitorSession";
import { InnertubeError } from "./innertubeClient";
import { selectBestAudioFormat, toResolvedStream, type AudioFormat, type ResolvedAudioStream } from "./innertubeAudioFormats";

// youtubei.js is ~700 KB minified; loading it here would put it in the
// startup bundle even though nothing needs it until the first play. It
// rides in its own chunk and is fetched on first use instead.
async function youtubei(): Promise<typeof import("youtubei.js/web")> {
  return import("youtubei.js/web");
}

interface WebRemixSession {
  visitorData: string;
  innertube: Innertube;
}

let sessionPromise: Promise<WebRemixSession> | null = null;
let evaluatorInstalled = false;

async function installPlayerEvaluator(): Promise<void> {
  if (evaluatorInstalled) return;
  const { Platform } = await youtubei();
  Platform.shim.eval = async (data, env) => {
    const args = [env.n, env.sp, env.sig].map((value) => JSON.stringify(value ?? ""));
    return new Function(`${data.output}\nreturn process(${args.join(", ")});`)();
  };
  evaluatorInstalled = true;
}

async function createSession(visitorData: string): Promise<WebRemixSession> {
  const { Innertube } = await youtubei();
  const innertube = await Innertube.create({
    visitor_data: visitorData,
    user_agent: navigator.userAgent,
    generate_session_locally: true,
    retrieve_player: true,
    // Browser fetch is CORS-blocked for youtube.com inside the Android WebView.
    fetch: (input, init) => platformFetch(input, init),
  });
  return { visitorData, innertube };
}

async function getSession(visitorData: string): Promise<WebRemixSession> {
  const existing = sessionPromise ? await sessionPromise.catch(() => null) : null;
  if (existing && existing.visitorData === visitorData) return existing;
  sessionPromise = createSession(visitorData);
  sessionPromise.catch(() => {
    sessionPromise = null;
  });
  return sessionPromise;
}

export function resetWebRemixSession(): void {
  sessionPromise = null;
}

/** Whether this client can mint the PO token WEB_REMIX needs. Older app
 * builds and the browser shim have no `mintPoToken`, so asking is pointless. */
export function canMintContentPoToken(): boolean {
  return typeof window !== "undefined" && typeof window.neritiumElectron?.mintPoToken === "function";
}

async function mintContentPoToken(videoId: string): Promise<string> {
  const mint = typeof window === "undefined" ? undefined : window.neritiumElectron?.mintPoToken;
  if (!mint) throw new InnertubeError("PO tokens need a newer Neritium app version.", 501);
  return mint(videoId);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
}

export async function resolveWebRemixAudioStream(
  videoId: string,
  options: { signal?: AbortSignal; preferredCodec?: "opus" | "aac" } = {},
): Promise<ResolvedAudioStream> {
  await installPlayerEvaluator();
  const [poToken, visitorData] = await Promise.all([mintContentPoToken(videoId), getClientVisitorData()]);
  throwIfAborted(options.signal);
  const { innertube } = await getSession(visitorData);
  throwIfAborted(options.signal);
  const info = await innertube.getBasicInfo(videoId, { client: "YTMUSIC", po_token: poToken });
  throwIfAborted(options.signal);
  const status = info.playability_status?.status;
  if (status !== "OK") throw new InnertubeError(info.playability_status?.reason || `WEB_REMIX: ${status}`, 403);

  const audioFormats = (info.streaming_data?.adaptive_formats ?? []).filter(
    (format) => format.has_audio && !format.has_video && format.mime_type.startsWith("audio/"),
  );
  const candidates: AudioFormat[] = audioFormats.map((format) => ({
    itag: format.itag,
    url: "",
    mimeType: format.mime_type,
    bitrate: format.bitrate || format.average_bitrate || 0,
    ...(Number(format.content_length) > 0 ? { contentLength: Number(format.content_length) } : {}),
  }));
  const best = selectBestAudioFormat(candidates, options.preferredCodec);
  const source = best ? audioFormats.find((format) => format.itag === best.itag) : undefined;
  if (!best || !source) throw new InnertubeError("WEB_REMIX returned no audio formats.", 502);

  const deciphered = await source.decipher(innertube.session.player);
  throwIfAborted(options.signal);
  const url = new URL(deciphered);
  url.searchParams.set("pot", poToken);
  return toResolvedStream({ ...best, url: url.toString() });
}
