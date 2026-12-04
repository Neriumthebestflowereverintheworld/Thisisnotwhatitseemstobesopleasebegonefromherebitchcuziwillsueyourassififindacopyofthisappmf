import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ApiSearchItem } from "@/shared/api";
import {
  addonTracksToSearchItems,
  searchAddons,
} from "@/features/addons/lib/search";
import { useAddonStore } from "@/features/addons/store/addonStore";
import { log } from "@/shared/utils/logger";

export interface UseSearchAllOptions {
  enabled: boolean;
  limit: number;
  debounceMs: number;
}

export interface UseSearchAllResult {
  items: ApiSearchItem[];
  loading: boolean;
  hasLoaded: boolean;
  partialWarning?: string;
  error: Error | null;
  runNow: () => void;
}

export function useSearchAll(
  query: string,
  options: UseSearchAllOptions,
): UseSearchAllResult {
  const [items, setItems] = useState<ApiSearchItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [partialWarning, setPartialWarning] = useState<string | undefined>();
  const [error, setError] = useState<Error | null>(null);

  const latestRequestIdRef = useRef(0);
  const lastFetchedQueryRef = useRef("");
  const lastFetchedRevisionRef = useRef(-1);
  const activeAbortRef = useRef<AbortController | null>(null);
  const trimmed = query.trim();
  const shouldRunSearch = options.enabled && trimmed.length >= 2;
  const addonRevision = useAddonStore((state) => state.revision);

  const runRequest = useCallback(
    async (requestId: number, q: string) => {
      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;

      setLoading(true);
      let nativeItems: ApiSearchItem[] = [];

      // Addons run alongside the native request, not after it. The promise
      // never rejects: a dead addon simply contributes no results.
      const addonPromise = searchAddons(q, controller.signal).catch((err) => {
        if (!controller.signal.aborted) {
          log(
            "yellow",
            "addons",
            `addon search failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        return [];
      });

      try {
        const res = await api.search(q, "all");
        if (requestId !== latestRequestIdRef.current) return;
        nativeItems = res.items;
        setItems(nativeItems);
        setPartialWarning(undefined);
        setError(null);
        setHasLoaded(true);
      } catch (err) {
        if (requestId !== latestRequestIdRef.current) return;
        nativeItems = [];
        setItems([]);
        setPartialWarning(undefined);
        setError(err instanceof Error ? err : new Error(String(err)));
        setHasLoaded(true);
      }

      if (requestId !== latestRequestIdRef.current || controller.signal.aborted) {
        return;
      }

      try {
        const addonTracks = await addonPromise;
        if (requestId !== latestRequestIdRef.current) return;
        if (addonTracks.length > 0) {
          setItems([
            ...addonTracksToSearchItems(addonTracks),
            ...nativeItems,
          ] as ApiSearchItem[]);
          setError(null);
        }
        lastFetchedQueryRef.current = q;
        lastFetchedRevisionRef.current = useAddonStore.getState().revision;
        setHasLoaded(true);
      } finally {
        if (requestId === latestRequestIdRef.current) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (trimmed.length < 2) {
      latestRequestIdRef.current += 1;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      setItems([]);
      setHasLoaded(false);
      setLoading(false);
      setPartialWarning(undefined);
      setError(null);
      lastFetchedQueryRef.current = "";
      lastFetchedRevisionRef.current = -1;
      return;
    }

    if (!options.enabled) {
      activeAbortRef.current?.abort();
      return;
    }

    if (
      lastFetchedQueryRef.current === trimmed &&
      lastFetchedRevisionRef.current === addonRevision &&
      items.length > 0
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
    }, options.debounceMs ?? 320);

    return () => {
      clearTimeout(timer);
      // A new query/revision (or unmount) must not leave addon fetches running.
      activeAbortRef.current?.abort();
    };
  }, [addonRevision, options.debounceMs, options.enabled, runRequest, trimmed]);

  const runNow = useCallback(() => {
    if (!shouldRunSearch) return;
    const requestId = ++latestRequestIdRef.current;
    void runRequest(requestId, trimmed);
  }, [runRequest, shouldRunSearch, trimmed]);

  return { items, loading, hasLoaded, partialWarning, error, runNow };
}
