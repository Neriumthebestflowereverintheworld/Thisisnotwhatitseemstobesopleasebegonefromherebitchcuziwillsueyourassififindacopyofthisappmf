import { describe, expect, it } from "vitest";
import worker from "./index";

type Row = Record<string, string | number | null>;

/**
 * Just enough D1 to run the create path: every statement the Worker issues is
 * recognised by its prefix and answered from arrays. Anything unrecognised
 * throws, so a new query cannot silently pass through untested.
 */
class FakeDb {
  playlists: Row[] = [];
  members: Row[] = [];
  tracks: Row[] = [];
  profiles: Row[] = [];

  prepare(sql: string) {
    const statement = (values: unknown[]) => ({
      bind: (...next: unknown[]) => statement(next),
      run: async () => {
        this.exec(sql, values);
        return {};
      },
      all: async <T>() => ({ results: this.exec(sql, values) as T[] }),
      first: async <T>() => ((this.exec(sql, values) as T[])[0] ?? null) as T | null,
    });
    return statement([]);
  }

  private exec(rawSql: string, values: unknown[]): Row[] {
    const sql = rawSql.replace(/\s+/g, " ").trim();

    if (sql.startsWith("SELECT id, created_at AS createdAt FROM shared_playlists")) {
      const [ownerId, sourceId] = values as string[];
      const match = this.playlists.find(
        (row) => row.owner_id === ownerId && row.source_playlist_id === sourceId,
      );
      return match ? [{ id: match.id, createdAt: match.created_at }] : [];
    }
    if (sql.startsWith("INSERT INTO shared_playlists")) {
      const [id, sourcePlaylistId, ownerId, title, description, coverUrl, createdAt, updatedAt] =
        values as string[];
      this.playlists.push({
        id,
        source_playlist_id: sourcePlaylistId,
        owner_id: ownerId,
        title,
        description,
        cover_url: coverUrl,
        created_at: createdAt,
        updated_at: updatedAt,
        revision: 1,
      });
      return [];
    }
    if (sql.startsWith("INSERT INTO shared_playlist_members")) {
      const [playlistId, userId, role, addedAt] = values as string[];
      this.members.push({ playlist_id: playlistId, user_id: userId, role, added_at: addedAt });
      return [];
    }
    if (sql.startsWith("INSERT INTO shared_playlist_user_profiles")) {
      const [userId, username, displayName, avatarUrl] = values as string[];
      this.profiles.push({ user_id: userId, username, displayName, avatarUrl });
      return [];
    }
    if (sql.startsWith("INSERT INTO shared_playlist_tracks")) {
      const [id, playlistId, trackJson, position, addedBy, addedAt] = values as [
        string,
        string,
        string,
        number,
        string,
        string,
      ];
      this.tracks.push({
        id,
        playlist_id: playlistId,
        track_json: trackJson,
        position,
        added_by: addedBy,
        added_at: addedAt,
      });
      return [];
    }
    if (sql.startsWith("SELECT track_json AS trackJson, position")) {
      const [playlistId] = values as string[];
      return this.tracks
        .filter((row) => row.playlist_id === playlistId)
        .map((row) => ({ trackJson: row.track_json, position: row.position }));
    }
    if (sql.startsWith("UPDATE shared_playlists SET updated_at")) {
      const [updatedAt, playlistId] = values as string[];
      const playlist = this.playlists.find((row) => row.id === playlistId);
      if (playlist) {
        playlist.updated_at = updatedAt;
        playlist.revision = Number(playlist.revision) + 1;
      }
      return [];
    }
    if (sql.startsWith("DELETE FROM shared_playlists")) {
      const [playlistId] = values as string[];
      this.playlists = this.playlists.filter((row) => row.id !== playlistId);
      return [];
    }
    if (sql.startsWith("SELECT p.*, m.role")) {
      const [id, userId] = values as string[];
      const playlist = this.playlists.find((row) => row.id === id);
      const membership = this.members.find(
        (row) => row.playlist_id === id && row.user_id === userId,
      );
      return playlist && membership ? [{ ...playlist, role: membership.role }] : [];
    }
    if (sql.startsWith("SELECT id, track_json, position, added_by, added_at")) {
      const [id] = values as string[];
      return this.tracks
        .filter((row) => row.playlist_id === id)
        .sort((a, b) => Number(a.position) - Number(b.position));
    }
    if (sql.startsWith("SELECT m.user_id AS id")) {
      const [id] = values as string[];
      return this.members
        .filter((row) => row.playlist_id === id)
        .map((row) => ({
          id: row.user_id,
          role: row.role,
          addedAt: row.added_at,
          username: null,
          displayName: null,
          avatarUrl: null,
        }));
    }
    throw new Error(`FakeDb: unhandled SQL\n${sql}`);
  }
}

/** The private playlist the Worker copies from; add tracks to simulate edits. */
function harness() {
  const EARLIER = "2024-01-01T00:00:00.000Z";
  const sourceTracks: Row[] = [
    { id: "track-a", title: "A", addedAt: EARLIER },
    { id: "track-b", title: "B", addedAt: EARLIER },
  ];
  const db = new FakeDb();
  const env = {
    DB: db,
    PRIMARY_API_URL: "https://api.example.com",
    PRIMARY_API: {
      fetch: async (input: string) => {
        const { pathname } = new URL(input);
        if (pathname === "/v1/me") {
          return Response.json({ id: "user-1", username: "luke" });
        }
        if (pathname === "/v1/me/playlists/pl-1") {
          return Response.json({
            playlist: { title: "Road trip", description: null },
            items: sourceTracks.map(({ addedAt, ...track }) => ({ track, addedAt })),
          });
        }
        return new Response("not found", { status: 404 });
      },
    },
  };
  const share = () =>
    worker.fetch(
      new Request("https://shared.example.com/playlists", {
        method: "POST",
        headers: { authorization: "Bearer token", "content-type": "application/json" },
        body: JSON.stringify({ sourcePlaylistId: "pl-1" }),
      }),
      env as never,
    );
  return { db, share, sourceTracks };
}

describe("sharing a playlist", () => {
  it("copies the playlist once", async () => {
    const { db, share } = harness();

    const response = await share();
    const body = (await response.json()) as { playlist: { id: string; items: Row[] } };

    expect(response.status).toBe(201);
    expect(db.playlists).toHaveLength(1);
    expect(db.tracks).toHaveLength(2);
    expect(body.playlist.items).toHaveLength(2);
  });

  it("returns the same shared copy when the playlist is shared again", async () => {
    const { db, share } = harness();

    const first = (await (await share()).json()) as { playlist: { id: string } };
    const second = await share();
    const secondBody = (await second.json()) as { playlist: { id: string; items: Row[] } };

    expect(second.status).toBe(200);
    expect(secondBody.playlist.id).toBe(first.playlist.id);
    expect(db.playlists).toHaveLength(1);
    expect(db.tracks).toHaveLength(2);
    expect(secondBody.playlist.items).toHaveLength(2);
  });

  it("appends songs the private playlist gained, keeping existing items", async () => {
    const { db, share, sourceTracks } = harness();

    await share();
    const before = db.tracks.map((row) => row.id);
    sourceTracks.push({
      id: "track-c",
      title: "C",
      addedAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const response = await share();
    const body = (await response.json()) as {
      playlist: { revision: number; items: Array<{ track: Row; position: number }> };
    };

    expect(response.status).toBe(200);
    expect(db.tracks).toHaveLength(3);
    expect(db.tracks.slice(0, 2).map((row) => row.id)).toEqual(before);
    expect(body.playlist.items.at(-1)?.track.id).toBe("track-c");
    expect(body.playlist.items.at(-1)?.position).toBe(2);
    expect(body.playlist.revision).toBe(2);
  });

  it("does not bring back songs a collaborator removed", async () => {
    const { db, share } = harness();

    await share();
    // A collaborator takes a track out of the shared copy.
    db.tracks = db.tracks.filter((row) => !String(row.track_json).includes("track-b"));

    const response = await share();
    const body = (await response.json()) as {
      playlist: { revision: number; items: Array<{ track: Row }> };
    };

    expect(response.status).toBe(200);
    expect(body.playlist.items.map((item) => item.track.id)).toEqual(["track-a"]);
    // Nothing was added, so the revision stays where the collaborator left it.
    expect(body.playlist.revision).toBe(1);
  });
});
