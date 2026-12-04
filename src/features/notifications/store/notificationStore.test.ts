import { beforeEach, describe, expect, it, vi } from "vitest";
import { useNotificationStore, unreadCount } from "./notificationStore";

describe("notificationStore", () => {
  beforeEach(() => {
    useNotificationStore.setState({
      items: [],
      toastsEnabled: true,
      soundEnabled: true,
      soundVolume: 0.6,
      revision: 0,
    });
  });

  it("pushes a notification and bumps the revision", () => {
    const { push } = useNotificationStore.getState();
    push({ kind: "info", title: "Hello", body: "world" });

    const { items, revision } = useNotificationStore.getState();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "info", title: "Hello", body: "world", read: false });
    expect(revision).toBe(1);
  });

  it("collapses identical back-to-back pushes", () => {
    const { push } = useNotificationStore.getState();
    push({ kind: "info", title: "Same", body: "same" });
    push({ kind: "info", title: "Same", body: "same" });

    const { items, revision } = useNotificationStore.getState();
    expect(items).toHaveLength(1);
    expect(revision).toBe(1);
  });

  it("keeps silent notifications out of the toast bridge but in the center", () => {
    const { push } = useNotificationStore.getState();
    push({ kind: "success", title: "Quiet one", silent: true });

    const { items, revision } = useNotificationStore.getState();
    expect(items[0].silent).toBe(true);
    expect(revision).toBe(1);
  });

  it("marks single and all notifications read", () => {
    const { push } = useNotificationStore.getState();
    push({ kind: "info", title: "one" });
    push({ kind: "info", title: "two" });

    useNotificationStore.getState().markRead(useNotificationStore.getState().items[0].id);
    expect(unreadCount(useNotificationStore.getState().items)).toBe(1);

    useNotificationStore.getState().markAllRead();
    expect(unreadCount(useNotificationStore.getState().items)).toBe(0);
  });

  it("removes and clears", () => {
    const { push } = useNotificationStore.getState();
    push({ kind: "info", title: "a" });
    push({ kind: "info", title: "b" });

    useNotificationStore.getState().remove(useNotificationStore.getState().items[0].id);
    expect(useNotificationStore.getState().items.map((n) => n.title)).toEqual(["a"]);

    useNotificationStore.getState().clear();
    expect(useNotificationStore.getState().items).toEqual([]);
  });

  it("caps the history at 40 entries", () => {
    vi.useFakeTimers();
    try {
      const { push } = useNotificationStore.getState();
      for (let i = 0; i < 50; i++) {
        push({ kind: "info", title: `note ${i}` });
        vi.advanceTimersByTime(4100); // escape the dedupe window
      }
      const items = useNotificationStore.getState().items;
      expect(items).toHaveLength(40);
      expect(items[0].title).toBe("note 49");
      expect(items[39].title).toBe("note 10");
    } finally {
      vi.useRealTimers();
    }
  });

  it("persists settings and items", () => {
    const state = useNotificationStore.getState();
    state.push({ kind: "update", title: "1.2.8" });
    state.setSoundEnabled(false);
    state.setSoundVolume(0.4);
    state.setToastsEnabled(false);

    const persisted = JSON.parse(localStorage.getItem("neritium_notifications_v1") || "{}");
    expect(persisted.state.items).toHaveLength(1);
    expect(persisted.state.soundEnabled).toBe(false);
    expect(persisted.state.toastsEnabled).toBe(false);
    expect(persisted.state.soundVolume).toBe(0.4);
  });
});
