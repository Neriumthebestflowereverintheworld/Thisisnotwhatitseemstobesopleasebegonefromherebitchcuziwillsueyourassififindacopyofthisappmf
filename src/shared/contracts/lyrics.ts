/** Bumped when the provider set changes, so old one-source caches refresh. */
export const LYRICS_PROVIDER_SET_VERSION = 6;

export type LyricsFormat = 'plain' | 'lrc' | 'ttml' | 'qrc' | 'richsync';

export type LyricsContentKind = 'plain' | 'line_synced' | 'word_synced' | 'syllable_synced';

export type LyricsSyncLevel = 'plain' | 'line_level' | 'word_level' | 'syllable_level';

export interface RawLyricsCandidate {
  matchedTrack?: {
    title?: string;
    artists?: string[];
    durationMs?: number;
  };
  lyrics: {
    format: LyricsFormat;
    content: string;
  };
  syncHint?: LyricsContentKind;
}

export interface LyricsQuality {
  total: number;
  match: number;
  content: number;
  sync: number;
  source: number;
  reasons: string[];
}

export interface LyricsContributor {
  username: string;
  url?: string;
}

/**
 * Credit the provider asks for. Spicy Lyrics requires the provider name on
 * every answer and, for community syncs, the uploader and maker as links;
 * lrc.red requires a credit with a link back to the song page.
 */
export interface LyricsAttribution {
  source?: string;
  provider?: string;
  /** Link back to the provider, required by its terms of use. */
  sourceUrl?: string;
  uploader?: LyricsContributor;
  maker?: LyricsContributor;
}

export interface LyricsCandidate extends RawLyricsCandidate {
  provider: string;
  contentKind: LyricsContentKind;
  syncLevel: LyricsSyncLevel;
  topPriority?: boolean;
  quality: LyricsQuality;
  attribution?: LyricsAttribution;
}

export type LyricsStreamEvent =
  | {
      type: 'metadata';
      track: {
        id: string;
        title: string;
        artists: { id: string; name: string }[];
        durationMs: number;
      };
    }
  | {
      type: 'provider';
      provider: string;
      status: 'found';
      syncLevel: LyricsSyncLevel;
      candidate: LyricsCandidate;
      durationMs?: number;
    }
  | {
      type: 'provider';
      provider: string;
      status: 'not_found';
      durationMs?: number;
    }
  | {
      type: 'provider';
      provider: string;
      status: 'error';
      message: string;
      durationMs?: number;
    }
  | {
      type: 'done';
      cached: boolean;
      best?: {
        provider: string;
        quality: number;
        syncLevel: LyricsSyncLevel;
      };
      status?: 'not_found';
    };
