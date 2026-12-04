-- One shared copy per (owner, source playlist).
--
-- Sharing the same private playlist more than once used to insert a second row,
-- so the library grew near-identical "Shared …" entries and collaborators ended
-- up spread across them. Existing duplicates are collapsed first, keeping the
-- copy that carries the most collaborators (ties: the oldest, then lowest id),
-- because that is the copy whose invites the user can still see.
--
-- The NOT IN subquery is fully materialised (window function), so the delete
-- walks a stable list instead of the table it is changing.
DELETE FROM shared_playlists
WHERE id NOT IN (
  SELECT id
  FROM (
    SELECT
      p.id,
      ROW_NUMBER() OVER (
        PARTITION BY p.owner_id, p.source_playlist_id
        ORDER BY (
          SELECT COUNT(*)
          FROM shared_playlist_members m
          WHERE m.playlist_id = p.id
        ) DESC,
        p.created_at ASC,
        p.id ASC
      ) AS keep_rank
    FROM shared_playlists p
  )
  WHERE keep_rank = 1
);

CREATE UNIQUE INDEX IF NOT EXISTS shared_playlists_owner_source
  ON shared_playlists(owner_id, source_playlist_id);
