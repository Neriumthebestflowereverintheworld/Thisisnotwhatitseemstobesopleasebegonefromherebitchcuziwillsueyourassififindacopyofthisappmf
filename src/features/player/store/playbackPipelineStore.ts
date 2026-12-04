import { create } from "zustand";
import type { Track } from "@/shared/types";
export interface PipelineStream {
  mimeType: string;
  codec?: string;
  bitrate?: number;
  bitDepth?: number;
  sampleRate?: number;
  audioQuality?: string;
  container?: string;
  providerId?: string;
}
import type { AudioQuality } from "./playerStore";

export type PipelineStatus = "idle" | "resolving" | "ready" | "error";
export type PipelineOutput = "web" | "native";

export interface PlaybackPipelineState {
  status: PipelineStatus;
  trackId: string | null;
  trackTitle: string | null;
  providerId: string | null;
  addonId: string | null;
  addonName: string | null;
  quality: AudioQuality | null;
  codec: string | null;
  bitrate: number | null;
  bitDepth: number | null;
  sampleRate: number | null;
  mimeType: string | null;
  container: string | null;
  audioQuality: string | null;
  lossless: boolean;
  hiRes: boolean;
  output: PipelineOutput;
  error: string | null;
  updatedAt: number;
}

interface PipelineActions {
  begin: (track: Track, quality: AudioQuality, output: PipelineOutput) => void;
  recordStream: (
    track: Track,
    stream: PipelineStream,
    quality: AudioQuality,
    output: PipelineOutput,
  ) => void;
  recordCached: (
    track: Track,
    mimeType: string | null,
    quality: AudioQuality,
    output: PipelineOutput,
  ) => void;
  recordError: (
    track: Track,
    error: unknown,
    output: PipelineOutput,
  ) => void;
  reset: () => void;
}

export type PlaybackPipelineStore = PlaybackPipelineState & PipelineActions;

const initial: PlaybackPipelineState = {
  status: "idle",
  trackId: null,
  trackTitle: null,
  providerId: null,
  addonId: null,
  addonName: null,
  quality: null,
  codec: null,
  bitrate: null,
  bitDepth: null,
  sampleRate: null,
  mimeType: null,
  container: null,
  audioQuality: null,
  lossless: false,
  hiRes: false,
  output: "web",
  error: null,
  updatedAt: 0,
};

function losslessFrom(codec: string | null, audioQuality: string | null, mimeType: string | null): boolean {
  const normalizedCodec = (codec ?? "").toLowerCase();
  // A native fallback can carry an addon's "LOSSLESS" search label while
  // actually serving AAC; the resolved codec is the source of truth.
  if (/aac|mp4a|mp3|mpeg|opus|vorbis|webm/.test(normalizedCodec)) return false;
  if (/flac|alac|wav|pcm|ape|dsd/.test(normalizedCodec)) return true;
  const normalizedQuality = (audioQuality ?? "").toUpperCase();
  return /LOSSLESS|HI-?RES/.test(normalizedQuality) || mimeType === "audio/flac";
}

function hiResFrom(
  bitDepth: number | null,
  sampleRate: number | null,
  audioQuality: string | null,
  quality: string | null,
): boolean {
  if (bitDepth !== null && bitDepth >= 24) return true;
  if (sampleRate !== null && sampleRate > 48_000) return true;
  return /HI-?RES|24-?BIT|96\s?KHZ|192\s?KHZ/i.test(
    `${audioQuality ?? ""} ${quality ?? ""}`,
  );
}

function codecFromMime(mimeType: string | null): string | null {
  const mime = (mimeType ?? "").toLowerCase();
  if (mime.includes("flac")) return "flac";
  if (mime.includes("mp4") || mime.includes("aac")) return "aac";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  if (mime.includes("ogg") || mime.includes("opus")) return "opus";
  if (mime.includes("wav")) return "pcm";
  return null;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error ?? "Playback stream could not be resolved.");
}

export const usePlaybackPipelineStore = create<PlaybackPipelineStore>()((set) => ({
  ...initial,

  begin: (track, quality, output) => {
    const addon = track.addon;
    const codec = addon?.codec ?? null;
    const audioQuality = addon?.audioQuality ?? addon?.quality ?? null;
    set({
      ...initial,
      status: "resolving",
      trackId: track.id,
      trackTitle: track.title,
      addonId: addon?.addonId ?? null,
      addonName: addon?.addonName ?? null,
      quality,
      codec,
      bitrate: addon?.bitrate ?? null,
      audioQuality,
      lossless: losslessFrom(codec, audioQuality, null),
      hiRes: hiResFrom(null, null, audioQuality, addon?.quality ?? null),
      output,
      updatedAt: Date.now(),
    });
  },

  recordStream: (track, stream, quality, output) => {
    const addon = track.addon;
    const providerId = stream.providerId ?? "native";
    const usesAddonMetadata =
      providerId === "addon" || providerId === "local-cache";
    const codec = stream.codec ?? addon?.codec ?? null;
    const bitrate = stream.bitrate ?? addon?.bitrate ?? null;
    const bitDepth = stream.bitDepth ?? null;
    const sampleRate = stream.sampleRate ?? null;
    const mimeType = stream.mimeType ?? null;
    const container = stream.container ?? addon?.format ?? null;
    const audioQuality =
      stream.audioQuality ??
      (usesAddonMetadata ? addon?.audioQuality ?? addon?.quality ?? null : null);

    set({
      ...initial,
      status: "ready",
      trackId: track.id,
      trackTitle: track.title,
      providerId,
      addonId: addon?.addonId ?? null,
      addonName: addon?.addonName ?? null,
      quality,
      codec,
      bitrate,
      bitDepth,
      sampleRate,
      mimeType,
      container,
      audioQuality,
      lossless: losslessFrom(codec, audioQuality, mimeType),
      hiRes: hiResFrom(
        bitDepth,
        sampleRate,
        audioQuality,
        usesAddonMetadata ? addon?.quality ?? null : null,
      ),
      output,
      updatedAt: Date.now(),
    });
  },

  recordCached: (track, mimeType, quality, output) => {
    const addon = track.addon;
    const codec = codecFromMime(mimeType) ?? addon?.codec ?? null;
    const audioQuality = addon?.audioQuality ?? addon?.quality ?? null;
    set({
      ...initial,
      status: "ready",
      trackId: track.id,
      trackTitle: track.title,
      providerId: "local-cache",
      addonId: addon?.addonId ?? null,
      addonName: addon?.addonName ?? null,
      quality,
      codec,
      bitrate: addon?.bitrate ?? null,
      mimeType,
      audioQuality,
      lossless: losslessFrom(codec, audioQuality, mimeType),
      hiRes: hiResFrom(null, null, audioQuality, addon?.quality ?? null),
      output,
      updatedAt: Date.now(),
    });
  },

  recordError: (track, error, output) => {
    const addon = track.addon;
    set({
      ...initial,
      status: "error",
      trackId: track.id,
      trackTitle: track.title,
      addonId: addon?.addonId ?? null,
      addonName: addon?.addonName ?? null,
      codec: addon?.codec ?? null,
      bitrate: addon?.bitrate ?? null,
      audioQuality: addon?.audioQuality ?? addon?.quality ?? null,
      output,
      error: errorMessage(error),
      updatedAt: Date.now(),
    });
  },

  reset: () => set({ ...initial }),
}));
