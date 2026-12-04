/**
 * PCM WAV encoding for explicit downloads.
 *
 * Downloads always leave the app as 16-bit PCM WAV, even when the source was
 * AAC/Opus. If the resolver supplied a lossless master, the WAV is a lossless
 * copy of it; if not, the WAV still plays everywhere but cannot restore detail
 * the lossy source already discarded.
 */

export const WAV_BITS_PER_SAMPLE = 16;

export function isLosslessStream(stream: {
  mimeType?: string;
  codec?: string;
}): boolean {
  const mime = (stream.mimeType ?? "").toLowerCase();
  const codec = (stream.codec ?? "").toLowerCase();
  if (mime.includes("flac") || mime.includes("alac") || mime.includes("wav")) {
    return true;
  }
  if (mime.includes("pcm") || mime.includes("aiff")) return true;
  return /(^|[^a-z])(flac|alac|pcm|lpcm)([^a-z]|$)/.test(codec);
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}

export function encodeWav(
  channels: Float32Array[],
  sampleRate: number,
  bitsPerSample = WAV_BITS_PER_SAMPLE,
): Blob {
  if (channels.length === 0) throw new Error("WAV encoding needs at least one channel");
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error("WAV encoding needs a positive sample rate");
  }
  if (bitsPerSample !== 16) {
    throw new Error("Only 16-bit PCM WAV is supported");
  }

  const channelCount = channels.length;
  const frameCount = channels[0]?.length ?? 0;
  if (channels.some((channel) => channel.length !== frameCount)) {
    throw new Error("WAV channels must have the same length");
  }

  const bytesPerSample = bitsPerSample / 8;
  const dataSize = frameCount * channelCount * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // format = PCM
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channelCount * bytesPerSample, true);
  view.setUint16(32, channelCount * bytesPerSample, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let channel = 0; channel < channelCount; channel += 1) {
      const sample = Math.max(-1, Math.min(1, channels[channel][frame] ?? 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: "audio/wav" });
}
