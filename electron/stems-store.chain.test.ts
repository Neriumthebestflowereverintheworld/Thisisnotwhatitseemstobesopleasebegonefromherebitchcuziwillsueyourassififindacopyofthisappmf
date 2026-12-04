import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChildProcess } from "node:child_process";
import { ipcMain } from "electron";

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "neritium-stems-chain-"));
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "neritium-stems-tmp-"));

vi.mock("electron", () => ({
  app: { getPath: vi.fn((name: string) => (name === "temp" ? tmpDir : userData)) },
  ipcMain: { handle: vi.fn() },
}));

process.env.VITE_API_URL = "https://api.test";
const { registerDemucsIpc } = await import("./stems-store");
const { processImpls } = (await import("./stems-store")) as unknown as {
  processImpls: {
    exec: (file: string, args: string[], opts?: unknown) => Promise<{ stdout: string }>;
    spawn: (...args: unknown[]) => unknown;
  };
};
registerDemucsIpc();

let pipInstalled = false;

function execImpl(file: string, args: string[]): Promise<{ stdout: string }> {
  const joined = args.join(" ");
  if (file === "demucs") return Promise.reject(new Error("not found"));
  if (file.endsWith("demucs.exe")) {
    // The runner only executes once pip has actually put it in place.
    return fs.existsSync(file)
      ? Promise.resolve({ stdout: "4.1.0" })
      : Promise.reject(new Error("not found"));
  }
  if (joined === "--version") return Promise.resolve({ stdout: "Python 3.12.4" });
  if (joined.includes("pip install")) {
    pipInstalled = true;
    return Promise.resolve({ stdout: "" });
  }
  if (joined.includes("sysconfig")) {
    const scriptsDir = path.join(tmpDir, "scripts");
    fs.mkdirSync(scriptsDir, { recursive: true });
    // The console script only appears once pip has actually run; before that
    // the dir exists but the runner is missing (probe must not find it).
    if (pipInstalled) fs.writeFileSync(path.join(scriptsDir, "demucs.exe"), Buffer.alloc(0));
    return Promise.resolve({ stdout: scriptsDir });
  }
  return Promise.reject(new Error(`unexpected execFile: ${file} ${joined}`));
}

function spawnImpl(runner: string, args: string[]): unknown {
  if (!runner.endsWith("demucs.exe")) throw new Error(`unexpected spawn: ${runner}`);
  if (!pipInstalled) throw new Error("spawn before install");
  // ["-n", "htdemucs", "-o", outDir, input]
  const outDir = args[3];
  const modelDir = path.join(outDir, "htdemucs", "htdemucs");
  fs.mkdirSync(modelDir, { recursive: true });
  for (const name of ["vocals", "drums", "bass", "other"]) {
    fs.writeFileSync(path.join(modelDir, `${name}.wav`), Buffer.alloc(64, 1));
  }
  const child = new EventEmitter() as unknown as {
    stderr: EventEmitter | null;
    kill: () => void;
    emit: (event: string, code?: number) => void;
  };
  child.stderr = new EventEmitter();
  child.kill = () => undefined;
  setImmediate(() => child.emit("close", 0));
  return child;
}

beforeEach(() => {
  pipInstalled = false;
  processImpls.exec = execImpl;
  processImpls.spawn = spawnImpl as unknown as typeof processImpls.spawn;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type SeparateResult = {
  ok: boolean;
  cached?: boolean;
  stems?: { name: string; path: string }[];
  error?: string;
};
type HandleCall = { args: unknown[] };
const handleCalls = ((ipcMain.handle as ReturnType<typeof vi.fn>).mock ??
  { calls: [] as HandleCall[] }) as unknown as { calls: unknown[][] };
const separateHandlerEntry = handleCalls.calls.find(
  (call) => call[0] === "stems:separate",
);
expect(separateHandlerEntry, "stems:separate handler registered").toBeTruthy();
const separate = separateHandlerEntry![1] as (
  _event: unknown,
  trackId: string,
  audioUrl: string,
) => Promise<SeparateResult>;

function stubFetch(map: Map<string, () => Response>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [needle, reply] of map) {
      if (url.includes(needle)) return reply();
    }
    return new Response("", { status: 404 });
  });
}

function wavResponse(): Response {
  return new Response(new Uint8Array(Buffer.alloc(64)), {
    status: 200,
    headers: { "content-type": "audio/wav" },
  });
}

describe("stems chain: endpoint first, local fallback", () => {
  it("when the endpoint is down, installs Demucs and separates locally", async () => {
    let separateCalls = 0;
    vi.stubGlobal(
      "fetch",
      stubFetch(new Map([
        ["/v1/tracks/t1abc/stems", () => {
          separateCalls += 1;
          return new Response(JSON.stringify({ code: "STEMS_UNAVAILABLE", message: "not configured" }), { status: 501 });
        }],
        ["https://example.com/song.m4a", () => new Response(new Uint8Array(Buffer.alloc(64)), { status: 200, headers: { "content-type": "audio/mpeg" } })],
      ])),
    );

    const result = await separate({}, "t1abc", "https://example.com/song.m4a");

    expect(result.ok, result.error).toBe(true);
    expect(separateCalls).toBe(1);
    expect(pipInstalled).toBe(true);
    const names = result.stems!.map((stem) => stem.name).sort();
    expect(names).toEqual(["bass", "drums", "other", "vocals"]);
    for (const stem of result.stems!) {
      // The handler hands back file:// URLs (audio.src-ready).
      expect(stem.path.startsWith("file://")).toBe(true);
      expect(fs.existsSync(new URL(stem.path))).toBe(true);
    }
  });

  it("endpoint-first: a working endpoint never touches local Python", async () => {
    let execCalled = false;
    processImpls.exec = async (file: string) => {
      execCalled = true;
      throw new Error(`unexpected exec: ${file}`);
    };
    processImpls.spawn = () => {
      throw new Error("local demucs must not run");
    };

    vi.stubGlobal(
      "fetch",
      stubFetch(new Map([
        ["/v1/tracks/t2abc/stems", () =>
          new Response(JSON.stringify({
            trackId: "t2abc",
            stems: [
              { name: "vocals", url: "https://stems.test/vocals.wav" },
              { name: "drums", url: "https://stems.test/drums.wav" },
            ],
          }), { status: 200 })],
        ["stems.test/", () => wavResponse()],
        ["https://example.com/song.m4a", () => new Response(new Uint8Array(Buffer.alloc(64)), { status: 200, headers: { "content-type": "audio/mpeg" } })],
      ])),
    );

    const result = await separate({}, "t2abc", "https://example.com/song.m4a");

    expect(result.ok, result.error).toBe(true);
    expect(result.cached).toBe(false);
    expect(execCalled).toBe(false);
  });
});
