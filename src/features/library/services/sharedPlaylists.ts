import { getValidAccessToken } from "@/shared/api/auth-session";
import { api } from "@/shared/api";
import { getApiBaseUrl } from "@/shared/api/baseUrl";

export const SHARED_PLAYLIST_PREFIX = "shared:";
// Shared playlists live on the SAME backend as everything else (/playlists/*
// right next to /v1/*), so the default is the active API base, resolved per
// request so an API failover is picked up. A separate deployment can still be
// chosen with VITE_SHARED_PLAYLISTS_URL, but the days of a second API for
// collaboration are over.
const CONFIGURED_URL = (
  import.meta.env.VITE_SHARED_PLAYLISTS_URL as string | undefined
)?.trim().replace(/\/+$/, "");

function sharedBase(): string {
  return CONFIGURED_URL || getApiBaseUrl();
}

/** Shared playlists are part of the main API now, so they are always on. */
export function areSharedPlaylistsConfigured(): boolean {
  return true;
}

export interface SharedPlaylistMember {
  id: string;
  role: "owner" | "editor";
  username?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
  addedAt: string;
}

export interface SharedPlaylistItem {
  id: string;
  track: Record<string, unknown>;
  position: number;
  addedBy: string;
  addedAt: string;
}

export interface SharedPlaylist {
  id: string;
  sourcePlaylistId: string;
  ownerId: string;
  title: string;
  description?: string | null;
  coverUrl?: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
  role: "owner" | "editor";
  trackCount?: number;
  members?: SharedPlaylistMember[];
  items?: SharedPlaylistItem[];
}

export function isSharedPlaylistId(id: string): boolean {
  return id.startsWith(SHARED_PLAYLIST_PREFIX);
}

export function getSharedPlaylistId(id: string): string {
  return isSharedPlaylistId(id) ? id.slice(SHARED_PLAYLIST_PREFIX.length) : id;
}

/** The shared-playlists deployment rejected the API's access token. */
export class SharedPlaylistsUnauthorizedError extends Error {
  readonly code = "SHARED_PLAYLISTS_UNAUTHORIZED";
  constructor() {
    super(
      "The collaborative-playlist service rejected this session. It must be deployed with the same JWT secret as the API.",
    );
  }
}

async function sharedRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const token = await getValidAccessToken();
  if (!token) throw new Error("Sign in to use collaborative playlists.");

  const response = await fetch(`${sharedBase()}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      authorization: `Bearer ${token}`,
      ...init.headers,
    },
  });
  if (response.status === 401) {
    throw new SharedPlaylistsUnauthorizedError();
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as
      | { error?: unknown }
      | null;
    const message =
      typeof body?.error === "string"
        ? body.error
        : `Collaborative playlist request failed (${response.status}).`;
    throw new Error(message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function listSharedPlaylists(): Promise<SharedPlaylist[]> {
  const response = await sharedRequest<{ items: SharedPlaylist[] }>("/playlists");
  return response.items;
}

export async function getSharedPlaylist(id: string): Promise<SharedPlaylist> {
  const response = await sharedRequest<{ playlist: SharedPlaylist }>(
    `/playlists/${encodeURIComponent(getSharedPlaylistId(id))}`,
  );
  return response.playlist;
}

export async function createSharedPlaylist(sourcePlaylistId: string): Promise<SharedPlaylist> {
  const response = await sharedRequest<{ playlist: SharedPlaylist }>("/playlists", {
    method: "POST",
    body: JSON.stringify({ sourcePlaylistId }),
  });
  return response.playlist;
}

/**
 * The shared copy that already belongs to this private playlist, if any.
 *
 * Sharing the same playlist twice used to mint a second shared copy, so the
 * library ended up with several "Shared …" entries for one playlist and the
 * collaborators spread across them. Listing is the cheap way to find the copy
 * the user already has; a failure here is not fatal because the create route
 * is itself idempotent per (owner, source playlist).
 */
export async function findSharedPlaylist(
  sourcePlaylistId: string,
): Promise<SharedPlaylist | null> {
  let summaries: SharedPlaylist[];
  try {
    summaries = await listSharedPlaylists();
  } catch {
    return null;
  }
  const match = summaries.find(
    (playlist) => playlist.sourcePlaylistId === sourcePlaylistId,
  );
  if (!match) return null;
  // The list carries summaries; the caller needs members and items.
  return getSharedPlaylist(match.id);
}

/** Share once: reuse the existing shared copy instead of creating another. */
export async function ensureSharedPlaylist(
  sourcePlaylistId: string,
): Promise<SharedPlaylist> {
  const existing = await findSharedPlaylist(sourcePlaylistId);
  if (existing) return existing;
  return createSharedPlaylist(sourcePlaylistId);
}

export async function invitePlaylistCollaborator(
  playlistId: string,
  userId: string,
): Promise<SharedPlaylist> {
  const response = await sharedRequest<{ playlist: SharedPlaylist }>(
    `/playlists/${encodeURIComponent(getSharedPlaylistId(playlistId))}/collaborators`,
    { method: "POST", body: JSON.stringify({ userId }) },
  );
  return response.playlist;
}

export function removePlaylistCollaborator(
  playlistId: string,
  userId: string,
): Promise<void> {
  return sharedRequest<void>(
    `/playlists/${encodeURIComponent(getSharedPlaylistId(playlistId))}/collaborators/${encodeURIComponent(userId)}`,
    { method: "DELETE" },
  );
}

export function leaveSharedPlaylist(playlistId: string, userId: string): Promise<void> {
  return removePlaylistCollaborator(playlistId, userId);
}

export function deleteSharedPlaylist(playlistId: string): Promise<void> {
  return sharedRequest<void>(
    `/playlists/${encodeURIComponent(getSharedPlaylistId(playlistId))}`,
    { method: "DELETE" },
  );
}

export async function addSharedPlaylistTrack(
  playlistId: string,
  trackId: string,
): Promise<void> {
  const track = await api.getTrack(trackId);
  await sharedRequest(
    `/playlists/${encodeURIComponent(getSharedPlaylistId(playlistId))}/tracks`,
    { method: "POST", body: JSON.stringify({ track }) },
  );
}

export function removeSharedPlaylistTrack(
  playlistId: string,
  itemId: string,
): Promise<void> {
  return sharedRequest<void>(
    `/playlists/${encodeURIComponent(getSharedPlaylistId(playlistId))}/tracks/${encodeURIComponent(itemId)}`,
    { method: "DELETE" },
  );
}

export function moveSharedPlaylistTrack(
  playlistId: string,
  itemId: string,
  beforeItemId: string | null,
): Promise<void> {
  return sharedRequest<void>(
    `/playlists/${encodeURIComponent(getSharedPlaylistId(playlistId))}/tracks/${encodeURIComponent(itemId)}/move`,
    { method: "PATCH", body: JSON.stringify({ beforeItemId }) },
  );
}
