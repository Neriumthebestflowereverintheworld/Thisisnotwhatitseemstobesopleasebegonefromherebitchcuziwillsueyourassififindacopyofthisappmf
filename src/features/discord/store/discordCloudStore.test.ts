import { describe, it, expect, vi, beforeEach } from "vitest";

const cloud = vi.hoisted(() => ({
  fetchDiscordCloudStatus: vi.fn(),
  fetchDiscordLinkStatus: vi.fn(),
  startDiscordLink: vi.fn(),
  openDiscordLink: vi.fn(),
  unlinkDiscord: vi.fn(),
  isDiscordCloudMissing: (err: unknown) =>
    Number((err as { status?: number })?.status) === 404 ||
    Number((err as { status?: number })?.status) === 501,
  cloudPresence: { reset: vi.fn(), clear: vi.fn() },
}));

vi.mock("@/shared/api/auth-session", () => ({
  getAuthSession: () => ({ accessToken: "token", refreshToken: "refresh" }),
}));
vi.mock("../cloud", () => cloud);

import { useDiscordCloudStore } from "./discordCloudStore";

describe("discordCloudStore.refresh", () => {
  beforeEach(() => {
    cloud.fetchDiscordCloudStatus.mockReset();
    cloud.cloudPresence.reset.mockReset();
    useDiscordCloudStore.setState({
      mode: "unknown",
      linked: false,
      username: undefined,
      linking: false,
      error: null,
    });
  });

  it("hides cloud presence when the backend says the feature is not available", async () => {
    cloud.fetchDiscordCloudStatus.mockResolvedValue({ linked: false, available: false });

    await useDiscordCloudStore.getState().refresh();

    expect(useDiscordCloudStore.getState().mode).toBe("unavailable");
    expect(useDiscordCloudStore.getState().linked).toBe(false);
    expect(cloud.cloudPresence.reset).toHaveBeenCalled();
  });

  it("treats a status without the availability flag as an enabled backend", async () => {
    cloud.fetchDiscordCloudStatus.mockResolvedValue({ linked: true, username: "luke" });

    await useDiscordCloudStore.getState().refresh();

    expect(useDiscordCloudStore.getState().mode).toBe("available");
    expect(useDiscordCloudStore.getState().linked).toBe(true);
    expect(useDiscordCloudStore.getState().username).toBe("luke");
  });

  it("still falls back to unavailable when the route is missing", async () => {
    cloud.fetchDiscordCloudStatus.mockRejectedValue({ status: 404 });

    await useDiscordCloudStore.getState().refresh();

    expect(useDiscordCloudStore.getState().mode).toBe("unavailable");
  });
});
