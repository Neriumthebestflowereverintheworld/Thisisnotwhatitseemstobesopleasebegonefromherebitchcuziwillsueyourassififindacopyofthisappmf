import test from "node:test";
import assert from "node:assert/strict";
import { downloadAudio } from "./neritium-tui.mjs";

function fakeFetch(responses) {
  let calls = 0;
  return async (url, init = {}) => {
    const call = responses[Math.min(calls, responses.length - 1)];
    calls += 1;
    const match = /bytes=(\d+)-/.exec(init.headers?.range ?? "");
    const start = match ? Number(match[1]) : 0;
    if (call.error) throw call.error;
    const body = call.body(start);
    return new Response(body, {
      status: 206,
      headers: {
        "content-range": "bytes " + start + "-" + (start + body.length - 1) + "/" + call.total,
        "content-length": String(body.length),
      },
    });
  };
}

test("downloadAudio resumes after a cut connection and verifies the full file", async () => {
  const full = Buffer.alloc(5_000_000, 7);
  const realFetch = globalThis.fetch;
  globalThis.fetch = fakeFetch([
    { total: full.length, body: (start) => full.subarray(start, start + 2_000_000) },
    { total: full.length, body: (start) => full.subarray(start) },
  ]);
  try {
    const buffer = await downloadAudio("https://example.test/videoplayback?clen=5000000");
    assert.equal(buffer.length, full.length);
    assert.ok(buffer.equals(full));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("downloadAudio refuses to return a truncated file", async () => {
  const full = Buffer.alloc(3_000_000, 7);
  const realFetch = globalThis.fetch;
  globalThis.fetch = fakeFetch([
    { total: full.length, body: (start) => full.subarray(start, start + 1_000_000) },
    { total: full.length, body: (start) => full.subarray(start, start + 500_000) },
  ]);
  try {
    await assert.rejects(
      downloadAudio("https://example.test/videoplayback?clen=3000000", { attempts: 2 }),
      /incomplete|failed/,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});
