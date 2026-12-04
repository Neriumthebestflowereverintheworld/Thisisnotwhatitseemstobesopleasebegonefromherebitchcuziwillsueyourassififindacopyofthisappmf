import { useNotificationStore } from "../store/notificationStore";

/** Public read-only broadcast feed served by the Discord bot worker. */
export const ANNOUNCEMENTS_URL = (
  (import.meta.env.VITE_ANNOUNCEMENTS_URL as string | undefined)?.trim() ||
  "https://api.neritium.xyz"
).replace(/\/+$/, "") + "/announcements";

const SEEN_KEY = "neritium_announcements_seen_v1";
/** Don't surface broadcasts that are already this old. */
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export interface ServerAnnouncement {
  id: string;
  title?: string;
  body?: string;
  createdAt?: string;
  author?: string;
}

function getSeen(): Set<string> {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function saveSeen(seen: Set<string>): void {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-200)));
  } catch {
    // best-effort; worst case a broadcast resurfaces once
  }
}

export async function fetchAnnouncements(
  url: string = ANNOUNCEMENTS_URL,
): Promise<ServerAnnouncement[]> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return [];
  const body = (await res.json()) as { announcements?: ServerAnnouncement[] };
  return Array.isArray(body.announcements) ? body.announcements : [];
}

/**
 * Pulls the broadcast feed and pushes anything unseen into the notification
 * center. Returns how many were new.
 */
export async function pollAnnouncements(
  fetchImpl: typeof fetchAnnouncements = fetchAnnouncements,
): Promise<number> {
  let items: ServerAnnouncement[] = [];
  try {
    items = await fetchImpl();
  } catch {
    return 0; // offline or feed down — silently try again next poll
  }

  const now = Date.now();
  const seen = getSeen();
  let pushed = 0;
  for (const item of items) {
    if (!item?.id || seen.has(item.id)) continue;
    if (now - Date.parse(item.createdAt ?? "") > MAX_AGE_MS) continue;
    useNotificationStore.getState().push({
      kind: "info",
      title: item.title || "Announcement",
      body: item.body,
    });
    seen.add(item.id);
    pushed += 1;
  }
  if (pushed > 0) saveSeen(seen);
  return pushed;
}
