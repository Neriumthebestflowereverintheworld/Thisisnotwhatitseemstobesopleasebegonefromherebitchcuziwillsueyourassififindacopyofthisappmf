import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ApiTrack } from "@/shared/api";
import { toClientTrack } from "@/shared/api";
import type { Track } from "@/shared/types";
import { mergeAddonTracks, searchAddons } from "@/features/addons/lib/search";
import { useAddonStore } from "@/features/addons/store/addonStore";
import { log } from "@/shared/utils/logger";

export interface UseSearchTracksOptions {
  enabled?: boolean;
  limit?: number;
  debounceMs?: number;
}

export interface UseSearchTracksResult {
  tracks: Track[];
  loading: boolean;
  hasLoaded: boolean;
  error: Error | null;
  partialWarning?: string;
  runNow: () => void;
}

export function useSearchTracks(
  query: string,
  options: UseSearchTracksOptions = {},
): UseSearchTracksResult {
  const { enabled = true, debounceMs = 250 } = options;
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [partialWarning, setPartialWarning] = useState<string | undefined>();

  const latestRequestIdRef = useRef(0);
  const lastFetchedQueryRef = useRef("");
  const lastFetchedRevisionRef = useRef(-1);
  const activeAbortRef = useRef<AbortController | null>(null);
  const trimmed = query.trim();
  const shouldRunSearch = enabled && trimmed.length >= 2;
  // A source being added, edited, deleted or toggled must refresh the results.
  const addonRevision = useAddonStore((state) => state.revision);

  const runRequest = useCallback(async (requestId: number, q: string) => {
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    setLoading(true);
    let nativeTracks: Track[] = [];

    // Addons run alongside the native request, not after it. The promise never
    // rejects: a dead addon simply contributes no results.
    const addonPromise = searchAddons(q, controller.signal).catch((err) => {
      if (!controller.signal.aborted) {
        log(
          "yellow",
          "addons",
          `addon search failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return [] as Track[];
    });

    try {
      const res = await api.search(q, "track");
      if (requestId !== latestRequestIdRef.current) return;
      nativeTracks = res.items
        .filter(
          (it): it is ApiTrack & { type: "track" } => it.type === "track",
        )
        .map(toClientTrack);
      setTracks(nativeTracks);
      setError(null);
      setPartialWarning(undefined);
      setHasLoaded(true);
    } catch (err) {
      if (requestId !== latestRequestIdRef.current) return;
      nativeTracks = [];
      setTracks([]);
      setError(err instanceof Error ? err : new Error(String(err)));
      setPartialWarning(undefined);
      setHasLoaded(true);
    }

    if (requestId !== latestRequestIdRef.current || controller.signal.aborted) {
      return;
    }

    try {
      const addonTracks = await addonPromise;
      if (requestId !== latestRequestIdRef.current) return;
      if (addonTracks.length > 0) {
        setTracks(mergeAddonTracks(addonTracks, nativeTracks));
        setError(null);
      }
      lastFetchedQueryRef.current = q;
      lastFetchedRevisionRef.current = useAddonStore.getState().revision;
      setHasLoaded(true);
    } finally {
      if (requestId === latestRequestIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (trimmed.length < 2) {
      latestRequestIdRef.current += 1;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      setTracks([]);
      setHasLoaded(false);
      setLoading(false);
      setError(null);
      setPartialWarning(undefined);
      lastFetchedQueryRef.current = "";
      lastFetchedRevisionRef.current = -1;
      return;
    }

    if (!enabled) {
      activeAbortRef.current?.abort();
      return;
    }

    if (
      lastFetchedQueryRef.current === trimmed &&
      lastFetchedRevisionRef.current === addonRevision &&
      tracks.length > 0
    ) {
      setLoading(false);
      setHasLoaded(true);
      return;
    }

    setLoading(true);
    const requestId = ++latestRequestIdRef.current;
    const timer = setTimeout(() => {
      // A manual run may have superseded this debounced request.
      if (requestId !== latestRequestIdRef.current) return;
      void runRequest(requestId, trimmed);
    }, debounceMs);

    return () => {
      clearTimeout(timer);
      // A new query/revision (or unmount) must not leave addon fetches running.
      activeAbortRef.current?.abort();
    };
  }, [addonRevision, debounceMs, enabled, runRequest, trimmed]);

  const runNow = useCallback(() => {
    if (!shouldRunSearch) return;
    const requestId = ++latestRequestIdRef.current;
    void runRequest(requestId, trimmed);
  }, [runRequest, shouldRunSearch, trimmed]);

  return { tracks, loading, hasLoaded, error, partialWarning, runNow };
}
