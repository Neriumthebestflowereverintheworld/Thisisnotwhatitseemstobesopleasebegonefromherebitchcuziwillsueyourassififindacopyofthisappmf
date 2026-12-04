import { encodeWav } from "./wav";

type AudioContextConstructor = new () => AudioContext;

function audioContextConstructor(): AudioContextConstructor | null {
  const scope = globalThis as typeof globalThis & {
    webkitAudioContext?: AudioContextConstructor;
  };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/**
 * Decodes a downloaded audio container in the renderer and re-encodes it as
 * 16-bit PCM WAV. Web Audio handles AAC, MP3, Opus, Vorbis, FLAC and WAV; the
 * platform ignores a codec it cannot decode instead of silently writing a file
 * with the wrong extension.
 */
export async function convertToWav(input: Blob): Promise<Blob> {
  const AudioContextClass = audioContextConstructor();
  if (!AudioContextClass) {
    throw new Error("WAV conversion is not supported on this platform");
  }

  const context = new AudioContextClass();
  try {
    const buffer = await context.decodeAudioData(await input.arrayBuffer());
    const channels = Array.from(
      { length: buffer.numberOfChannels },
      (_, index) => buffer.getChannelData(index),
    );
    return encodeWav(channels, buffer.sampleRate);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not decode the source audio for WAV conversion: ${message}`);
  } finally {
    void context.close().catch(() => {});
  }
}
