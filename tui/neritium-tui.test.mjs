import test from "node:test";
import assert from "node:assert/strict";
import {
  parseLrc,
  lyricLineAt,
  searchTracks,
  NeritiumTui,
  MpvIpc,
  moveQueueItem,
  shuffleQueue,
} from "./neritium-tui.mjs";

test("parses LRC timestamps, multiple stamps, and millisecond fractions", () => {
  const lines = parseLrc("[00:12.50]first\n[00:08.2][00:09.20]second\nnot timed");
  assert.deepEqual(lines, [
    { t: 8200, text: "second" },
    { t: 9200, text: "second" },
    { t: 12500, text: "first" },
  ]);
});

test("returns the lyric active at a playback position", () => {
  const lines = [
    { t: 1000, text: "first" },
    { t: 2500, text: "second" },
  ];
  assert.equal(lyricLineAt(lines, 999), null);
  assert.equal(lyricLineAt(lines, 1000).text, "first");
  assert.equal(lyricLineAt(lines, 3000).text, "second");
});

test("keyboard commands queue, remove, and toggle lyrics", async () => {
  const app = new NeritiumTui();
  app.results = [{ id: "abcdefghijk", title: "Queue me", artist: "Artist", durationMs: 0 }];
  app.selectedResult = 0;
  app.searchFocus = false; // keys route to the lists after a search
  await app.addSelected();
  assert.equal(app.queue.length, 1);
  app.activePane = "queue";
  await app.handleKey("d", { name: "d" });
  assert.equal(app.queue.length, 0);
  app.activePane = "results";
  await app.handleKey("l", { name: "l" });
  assert.equal(app.lyricsEnabled, false);
});

test("search returns deduplicated playable items with metadata", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    contents: {
      tabbedSearchResultsRenderer: {
        tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [
          { musicCardShelfRenderer: { title: { runs: [{ text: "Song A", navigationEndpoint: { watchEndpoint: { videoId: "abcdefghijk" } } }] }, subtitle: { content: "Song • Artist A • 3:12" } } },
          { itemSectionRenderer: { contents: [{ musicResponsiveListItemRenderer: {
            flexColumns: [
              { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Song B", navigationEndpoint: { watchEndpoint: { videoId: "lmnopqrstuv" } } }] } } },
              { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Song • Artist B" }] } } },
              { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "4:05" }] } } },
            ],
          } }] } },
        ] } } } }],
      },
    },
  }));
  try {
    const results = await searchTracks("test query");
    assert.deepEqual(results, [
      { id: "abcdefghijk", title: "Song A", artist: "Artist A", durationMs: 192000 },
      { id: "lmnopqrstuv", title: "Song B", artist: "Artist B", durationMs: 245000 },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("moveQueueItem swaps neighbours and ignores out-of-range moves", () => {
  const queue = [
    { id: "a" },
    { id: "b" },
    { id: "c" },
  ];
  assert.deepEqual(moveQueueItem(queue, 0, 1), { queue: [{ id: "b" }, { id: "a" }, { id: "c" }], selected: 1 });
  assert.deepEqual(moveQueueItem(queue, 2, 1), { queue, selected: 2 });
  assert.deepEqual(moveQueueItem(queue, 0, -1), { queue, selected: 0 });
  // The input stays untouched so a failed move cannot corrupt the pane.
  assert.deepEqual(queue, [{ id: "a" }, { id: "b" }, { id: "c" }]);
});

test("shuffleQueue keeps every track exactly once", () => {
  const queue = Array.from({ length: 12 }, (_, i) => ({ id: `id-${i}` }));
  const shuffled = shuffleQueue(queue);
  assert.deepEqual(shuffled.slice().sort((a, b) => Number(a.id.slice(3)) - Number(b.id.slice(3))), queue);
  assert.notEqual(shuffled, queue);
});

test("mpv ipc lines settle pending requests and capture property changes", () => {
  const ipc = new MpvIpc("\\\\.\\pipe\\test");
  const settled = [];
  ipc.connected = true;
  ipc.pending.set(7, (value) => settled.push(value));
  ipc.handleLine(JSON.stringify({ event: "property-change", property: "pause", data: true }));
  ipc.handleLine(JSON.stringify({ event: "property-change", property: "duration", data: 201.5 }));
  ipc.handleLine(JSON.stringify({ request_id: 7, error: "success", data: 42.25 }));
  ipc.handleLine("not json at all");
  assert.equal(ipc.paused, true);
  assert.equal(ipc.durationSec, 201.5);
  assert.deepEqual(settled, [42.25]);
  // Failed responses resolve null instead of hanging the caller.
  ipc.pending.set(8, (value) => settled.push(value));
  ipc.handleLine(JSON.stringify({ request_id: 8, error: "error" }));
  assert.deepEqual(settled, [42.25, null]);
});

test("pause degrades to a hint when there is no controllable player", async () => {
  const app = new NeritiumTui();
  app.searchFocus = false; // keys route to the lists after a search
  await app.handleKey(" ", { name: "space" });
  assert.match(app.statusMessage, /mpv/);
  await app.handleKey("\x1b[C", { name: "right" });
  assert.match(app.statusMessage, /mpv/);
});

test("repeat keeps the played track looping in the queue", async () => {
  const app = new NeritiumTui();
  app.queue = [{ id: "abcdefghijk", title: "Loop me", artist: "Artist", durationMs: 0 }];
  app.toggleRepeat();
  assert.equal(app.repeatQueue, true);
  // Stop resolving/starting: the interesting part is queue bookkeeping.
  app.start = async () => {};
  app.render = () => {};
  await app.playNext();
  assert.equal(app.queue.length, 1);
  assert.equal(app.queue[0].id, "abcdefghijk");
});

test("double-run and re-entrant setup are refused", () => {
  // A second run() in the same process must not stack tickers, listeners,
  // and proxy servers over the first: it refuses with exit code 1.
  const first = new NeritiumTui();
  first.stdinIsTty = true;
  first.exiting = false;
  NeritiumTui.running = null;
  const silence = process.stdout.write;
  process.stdout.write = () => true;
  first.run();
  process.stdout.write = silence;
  const second = new NeritiumTui();
  const messages = [];
  second.write = (text) => messages.push(text);
  second.run();
  assert.ok(messages.join("").includes("already running"), "second run prints a refusal");
  assert.equal(process.exitCode, 1);
  process.exitCode = 0;
  // Re-running the same instance is a no-op too.
  const wasExiting = first.exiting;
  first.run();
  assert.equal(first.exiting, wasExiting);
  first.shutdown();
  NeritiumTui.running = null;
});

test("startTicker never stacks a second render loop", async () => {
  const app = new NeritiumTui();
  app.stdinIsTty = true;
  let renders = 0;
  const realRender = app.render.bind(app);
  app.render = () => {
    renders += 1;
  };
  app.startTicker();
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  // A stray second call must replace the interval, not add to it.
  app.startTicker();
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  app.shutdown();
  // Two intervals of 500ms per phase: a stacked ticker would show 8+.
  assert.equal(renders, 4);
});

test("lyrics row pairs the sung line with the next one", () => {
  const app = new NeritiumTui();
  app.current = { track: { id: "x" }, startedAt: Date.now(), lyrics: null, ipc: null };
  const fallback = app.lyricsRow(80);
  assert.match(fallback, /Finding synced lyrics/);
  app.current.lyrics = { lines: [
    { t: 0, text: "first line" },
    { t: 4000, text: "second line" },
  ], provider: "LRCLIB" };
  const early = app.lyricsRow(80);
  assert.match(early, /first line/);
  assert.match(early, /second line/);
  app.current.ipc = { connected: true, positionSec: 5, paused: false, durationSec: null };
  const late = app.lyricsRow(80);
  assert.match(late, /second line/);
  assert.doesNotMatch(late, /first line/);
});

test("interactive frames use CRLF rows and erase-to-EOL", () => {
  const app = new NeritiumTui();
  app.stdinIsTty = true;
  app.exiting = false;
  const frames = [];
  app.write = (text) => frames.push(text);
  app.render();
  const frame = frames.join("");
  // Terminals that do not turn LF into CRLF smeared every frame diagonally.
  assert.ok(frame.includes("\r\n"), "rows must be joined with CRLF");
  assert.ok(frame.includes("\x1b[K"), "each row must clear its tail");
  assert.ok(!/[^\r]\n/.test(frame), "no bare LF may remain in the frame");
});
