import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

export type NotificationKind = "info" | "success" | "error" | "update";

export interface NotificationRecord {
  id: string;
  kind: NotificationKind;
  title: string;
  body?: string;
  createdAt: number;
  read: boolean;
  /** quiet ones skip the toast and the chime, but stay in the center */
  silent?: boolean;
}

export interface PushInput {
  kind: NotificationKind;
  title: string;
  body?: string;
  /**
   * Set false to land the notification in the center without a toast or
   * chime — for background noise the user does not need to be poked by.
   */
  silent?: boolean;
}

interface NotificationsState {
  items: NotificationRecord[];
  toastsEnabled: boolean;
  soundEnabled: boolean;
  /** 0..1 chime volume */
  soundVolume: number;
  /** increments on every accepted push; drives the toast bridge */
  revision: number;

  push: (input: PushInput) => void;
  markRead: (id: string) => void;
  markAllRead: () => void;
  remove: (id: string) => void;
  clear: () => void;
  setToastsEnabled: (enabled: boolean) => void;
  setSoundEnabled: (enabled: boolean) => void;
  setSoundVolume: (volume: number) => void;
}

const MAX_ITEMS = 40;
const DEDUPE_WINDOW_MS = 4_000;

let counter = 0;
const nextId = () => `n_${Date.now().toString(36)}_${(counter++).toString(36)}`;

export const useNotificationStore = create<NotificationsState>()(
  persist(
    (set, get) => ({
      items: [],
      toastsEnabled: true,
      soundEnabled: true,
      soundVolume: 0.6,
      revision: 0,

      push: (input) => {
        const now = Date.now();
        const latest = get().items[0];
        // collapse identical repeats fired back-to-back
        if (
          latest &&
          latest.title === input.title &&
          latest.body === input.body &&
          now - latest.createdAt < DEDUPE_WINDOW_MS
        ) {
          return;
        }
        const record: NotificationRecord = {
          id: nextId(),
          kind: input.kind,
          title: input.title,
          body: input.body,
          createdAt: now,
          read: false,
          silent: input.silent,
        };
        set({
          items: [record, ...get().items].slice(0, MAX_ITEMS),
          revision: get().revision + 1,
        });
      },

      markRead: (id) =>
        set({
          items: get().items.map((n) => (n.id === id ? { ...n, read: true } : n)),
        }),

      markAllRead: () => set({ items: get().items.map((n) => ({ ...n, read: true })) }),

      remove: (id) => set({ items: get().items.filter((n) => n.id !== id) }),

      clear: () => set({ items: [] }),

      setToastsEnabled: (toastsEnabled) => set({ toastsEnabled }),
      setSoundEnabled: (soundEnabled) => set({ soundEnabled }),
      setSoundVolume: (soundVolume) => set({ soundVolume }),
    }),
    {
      name: "neritium_notifications_v1",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        items: state.items.slice(0, MAX_ITEMS),
        toastsEnabled: state.toastsEnabled,
        soundEnabled: state.soundEnabled,
        soundVolume: state.soundVolume,
      }),
    },
  ),
);

export function unreadCount(items: NotificationRecord[]): number {
  return items.reduce((total, n) => total + (n.read ? 0 : 1), 0);
}
