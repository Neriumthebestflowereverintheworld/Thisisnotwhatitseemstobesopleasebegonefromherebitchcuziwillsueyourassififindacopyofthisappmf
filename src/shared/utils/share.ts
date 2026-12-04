// base url of the share-link landing page: neritium.xyz serves a card that
// bounces listeners to the neritium:// deeplink (site/src/App.svelte share route)
export const SHARE_BASE_URL = "https://neritium.xyz";

export type ShareEntityType = "artist" | "album" | "playlist" | "track";

// builds a public share link: the landing page opens the entity in the app,
// or points people at the download when Neritium isn't installed
export function buildShareUrl(type: ShareEntityType, id: string): string {
  return `${SHARE_BASE_URL}/${type}?id=${encodeURIComponent(id)}`;
}
