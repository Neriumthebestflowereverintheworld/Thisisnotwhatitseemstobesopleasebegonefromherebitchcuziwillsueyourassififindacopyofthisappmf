import type { TrackArtist as ContractTrackArtist } from "../contracts";

export interface TrackArtist {
  id?: string;
  name: string;
}

/** Metadata keeping an externally sourced (addon) result playable. */
export interface AddonTrackRef {
  addonId: string;
  addonName: string;
  /** Opaque upstream id; pass through URL-encoded and unmodified. */
  trackId: string;
  streamURL?: string | null;
  codec?: string | null;
  format?: string | null;
  audioQuality?: string | null;
  quality?: string | null;
  bitrate?: number | null;
}

export interface Track {
  id: string;
  playlistItemId?: string;
  /** When the track was added to its playlist (ISO timestamp); drives "recently added" sorting. */
  playlistAddedAt?: string;
  title: string;
  artists: string;
  artistId?: string;
  artistList?: (ContractTrackArtist | TrackArtist)[];
  coverUrl: string;
  durationMs: number;
  playCount: number;
  explicit?: boolean;
  releaseDate?: string;
  album?: {
    id: string;
    title: string;
  };
  /** Present only on results served by an addon source. */
  addon?: AddonTrackRef;
}
