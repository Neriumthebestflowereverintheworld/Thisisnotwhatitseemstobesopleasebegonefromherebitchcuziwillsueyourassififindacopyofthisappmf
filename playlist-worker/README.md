# Shared playlist worker

This Cloudflare Worker stores collaborative playlist copies and their member
lists in D1. It authenticates every request by validating the caller's Liner
access token against the primary API. Playlist creation reads the caller's
private source playlist through that API; invited editors can then edit the
shared copy independently of the source playlist.

## Deploy

1. Create a D1 database and set its name and ID in `wrangler.toml`.
2. Run `wrangler d1 migrations apply liner --remote`.
3. Deploy the primary API first, in the same Cloudflare account.
4. Deploy with `wrangler deploy`.
5. Set `VITE_SHARED_PLAYLISTS_URL` to the deployed Worker URL when building the
   app.

`PRIMARY_API_URL` only names the API logically: the request itself travels over
the `PRIMARY_API` service binding. Both Workers share the `*.workers.dev` zone,
and a plain `fetch()` from one to the other is refused with Cloudflare error
1042 (loop protection), which surfaces to the app as a 401 on every request.

## One shared copy per playlist

`POST /playlists` is idempotent per (owner, source playlist): a unique index in
`migrations/0002_one_shared_copy_per_source.sql` enforces it, and re-sharing an
already-shared playlist returns the existing copy (`200`) instead of creating a
second one. Songs added to the private playlist *after* it was shared are
appended, so pressing share again syncs additions without duplicating items,
collaborators or revision history.

The copy is otherwise independent: removing a track in the shared copy sticks
(it is not re-appended, because a track that predates the copy was only ever
removed on purpose), and later renames or removals on the private side do not
propagate.
