import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchAnnouncements,
  pollAnnouncements,
  type ServerAnnouncement,
} from "./announcements";
import { useNotificationStore } from "../store/notificationStore";

function announceFixture(overrides: Partial<ServerAnnouncement> = {}): ServerAnnouncement {
  return {
    id: "a1",
    title: "Maintenance tonight",
    body: "The API restarts at 02:00 UTC.",
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

/** Stub that mirrors fetchAnnouncements: items or [] on failure. */
function stubFetch(items: ServerAnnouncement[], ok = true) {
  return (ok ? vi.fn().mockResolvedValue(items) : vi.fn().mockResolvedValue([])) as unknown as typeof fetchAnnouncements;
}

describe("pollAnnouncements", () => {
  beforeEach(() => {
    localStorage.clear();
    useNotificationStore.setState({ items: [], revision: 0 });
  });

  it("pushes unseen announcements into the notification store", async () => {
    const pushed = await pollAnnouncements(stubFetch([announceFixture()]));
    const { items } = useNotificationStore.getState();
    expect(pushed).toBe(1);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: "Maintenance tonight", kind: "info" });
  });

  it("does not re-push the same announcement", async () => {
    await pollAnnouncements(stubFetch([announceFixture()]));
    const pushed = await pollAnnouncements(stubFetch([announceFixture()]));
    expect(pushed).toBe(0);
    expect(useNotificationStore.getState().items).toHaveLength(1);
  });

  it("skips stale announcements instead of flooding on first run", async () => {
    const stale = announceFixture({
      id: "old",
      createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const pushed = await pollAnnouncements(stubFetch([stale]));
    expect(pushed).toBe(0);
    expect(useNotificationStore.getState().items).toHaveLength(0);
  });

  it("returns 0 quietly when the feed is down", async () => {
    const failing = vi.fn().mockRejectedValue(new Error("offline")) as unknown as typeof fetchAnnouncements;
    expect(await pollAnnouncements(failing)).toBe(0);
  });

  it("handles non-ok responses", async () => {
    expect(await pollAnnouncements(stubFetch([], false))).toBe(0);
  });
});
