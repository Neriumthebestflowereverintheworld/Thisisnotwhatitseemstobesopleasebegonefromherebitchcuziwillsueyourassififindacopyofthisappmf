import { describe, expect, it } from "vitest";
import { encodeWav, isLosslessStream } from "./wav";

function ascii(view: DataView, offset: number, length: number): string {
  let text = "";
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(view.getUint8(offset + index));
  }
  return text;
}

describe("encodeWav", () => {
  it("writes a 16-bit stereo PCM header and interleaves the channels", async () => {
    const left = new Float32Array([0, 1, -1]);
    const right = new Float32Array([0, -1, 1]);
    const wav = encodeWav([left, right], 48_000);
    const view = new DataView(await wav.arrayBuffer());

    expect(wav.type).toBe("audio/wav");
    expect(ascii(view, 0, 4)).toBe("RIFF");
    expect(ascii(view, 8, 4)).toBe("WAVE");
    expect(ascii(view, 12, 4)).toBe("fmt ");
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(ascii(view, 36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(12);
    expect(view.byteLength).toBe(56);

    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(0);
    expect(view.getInt16(48, true)).toBe(32767);
    expect(view.getInt16(50, true)).toBe(-32768);
    expect(view.getInt16(52, true)).toBe(-32768);
    expect(view.getInt16(54, true)).toBe(32767);
  });

  it("rejects mismatched channel lengths", () => {
    expect(() => encodeWav([new Float32Array(2), new Float32Array(3)], 44_100)).toThrow(
      /same length/,
    );
  });
});

describe("isLosslessStream", () => {
  it("recognises lossless containers and codecs", () => {
    expect(isLosslessStream({ mimeType: "audio/flac", codec: "flac" })).toBe(true);
    expect(isLosslessStream({ mimeType: "audio/mp4", codec: "alac" })).toBe(true);
    expect(isLosslessStream({ mimeType: "audio/wav" })).toBe(true);
    expect(isLosslessStream({ mimeType: "audio/L24", codec: "pcm_s24le" })).toBe(true);
  });

  it("does not mistake lossy streams for lossless ones", () => {
    expect(isLosslessStream({ mimeType: "audio/webm", codec: "opus" })).toBe(false);
    expect(isLosslessStream({ mimeType: "audio/mp4", codec: "mp4a.40.2" })).toBe(false);
    expect(isLosslessStream({ mimeType: "audio/mpeg", codec: "mp3" })).toBe(false);
  });
});
