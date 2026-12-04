import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/api/auth-session", () => ({
  getValidAccessToken: async () => "test-token",
}));

import {
  ensureSharedPlaylist,
  findSharedPlaylist,
} from "./sharedPlaylists";

const summary = (id: string, sourcePlaylistId: string) => ({
  id,
  sourcePlaylistId,
  ownerId: "user-1",
  title: "Road trip",
  createdAt: "2024-05-01T00:00:00.000Z",
  updatedAt: "2024-05-01T00:00:00.000Z",
  revision: 3,
  role: "owner" as const,
  trackCount: 2,
});

function respond(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function mockFetch(handler: (url: string, init?: RequestInit) => Response) {
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  );
  vi.stubGlobal("fetch", spy);
  return spy;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("findSharedPlaylist", () => {
  it("returns the shared copy created from the same private playlist", async () => {
    const calls: string[] = [];
    mockFetch((url) => {
      calls.push(url);
      if (url.endsWith("/playlists")) {
        return respond({ items: [summary("shared-a", "playlist-1")] });
      }
      return respond({
        playlist: { ...summary("shared-a", "playlist-1"), members: [], items: [] },
      });
    });

    const found = await findSharedPlaylist("playlist-1");

    expect(found?.id).toBe("shared-a");
    expect(found?.members).toEqual([]);
    // The list carries summaries only, so the copy is re-read in full.
    expect(calls.some((url) => url.endsWith("/playlists/shared-a"))).toBe(true);
  });

  it("returns null when nothing was shared from that playlist", async () => {
    mockFetch(() => respond({ items: [summary("shared-b", "playlist-2")] }));

    expect(await findSharedPlaylist("playlist-1")).toBeNull();
  });

  it("returns null instead of throwing when the service is unreachable", async () => {
    mockFetch(() => respond({ error: "Authentication required" }, 401));

    expect(await findSharedPlaylist("playlist-1")).toBeNull();
  });
});

describe("ensureSharedPlaylist", () => {
  it("reuses the existing copy without creating a second one", async () => {
    const spy = mockFetch((url) => {
      if (url.endsWith("/playlists")) {
        return respond({ items: [summary("shared-a", "playlist-1")] });
      }
      return respond({ playlist: summary("shared-a", "playlist-1") });
    });

    const playlist = await ensureSharedPlaylist("playlist-1");

    expect(playlist.id).toBe("shared-a");
    const posts = spy.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(0);
  });

  it("creates the copy once when the playlist has never been shared", async () => {
    const spy = mockFetch((url, init) => {
      if (url.endsWith("/playlists") && init?.method === "POST") {
        return respond({ playlist: summary("shared-new", "playlist-9") }, 201);
      }
      return respond({ items: [] });
    });

    const playlist = await ensureSharedPlaylist("playlist-9");

    expect(playlist.id).toBe("shared-new");
    const posts = spy.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body))).toEqual({ sourcePlaylistId: "playlist-9" });
  });
});
