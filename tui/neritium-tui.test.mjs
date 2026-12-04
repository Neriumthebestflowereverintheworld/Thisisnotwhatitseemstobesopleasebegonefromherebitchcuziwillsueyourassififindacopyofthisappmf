import test from "node:test";
import assert from "node:assert/strict";
import { parseLrc, lyricLineAt, searchTracks, NeritiumTui } from "./neritium-tui.mjs";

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
