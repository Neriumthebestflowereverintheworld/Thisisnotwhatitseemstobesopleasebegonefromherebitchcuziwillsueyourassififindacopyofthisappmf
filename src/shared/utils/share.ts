// base url of the share-link landing page: the backend serves a card that
// bounces listeners to the neritium:// deeplink (api-worker/src/share.ts; the
// static site keeps its own copy of the same card at neritium.xyz/<type>)
export const SHARE_BASE_URL = "https://api.neritium.xyz";

export type ShareEntityType = "artist" | "album" | "playlist" | "track";

// builds a public share link: the landing page opens the entity in the app,
// or points people at the download when Neritium isn't installed
export function buildShareUrl(type: ShareEntityType, id: string): string {
  return `${SHARE_BASE_URL}/${type}?id=${encodeURIComponent(id)}`;
}
