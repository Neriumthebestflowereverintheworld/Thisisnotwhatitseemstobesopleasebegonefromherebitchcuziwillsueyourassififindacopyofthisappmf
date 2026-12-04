import { beforeEach, describe, expect, it, vi } from "vitest";
import { platformFetch } from "@/platform/http";
import { getClientVisitorData } from "@/shared/api/visitorSession";
import { getAccountAccessToken } from "./ytmusic/accountAuth";
import { InnertubeError, postInnertube } from "./innertubeClient";

const { resetClientVisitorData } = vi.hoisted(() => ({ resetClientVisitorData: vi.fn() }));

vi.mock("@/platform/http", () => ({ platformFetch: vi.fn() }));
vi.mock("@/shared/api/visitorSession", () => ({
  getClientVisitorData: vi.fn(),
  resetClientVisitorData,
}));
vi.mock("./ytmusic/accountAuth", () => ({ getAccountAccessToken: vi.fn(() => null) }));

const fetchMock = vi.mocked(platformFetch);
const visitorMock = vi.mocked(getClientVisitorData);
const accountMock = vi.mocked(getAccountAccessToken);
function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("postInnertube", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    visitorMock.mockReset();
    accountMock.mockReset();
    accountMock.mockReturnValue(null);
    resetClientVisitorData.mockReset();
    visitorMock.mockResolvedValue("VD123");
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
  });

  it("authorizes the player request as the connected Google account", async () => {
    accountMock.mockReturnValue("ya29.account-token");

    await postInnertube("player", { videoId: "aaaaaaaaaaa" });

    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer ya29.account-token");
    expect(headers["x-goog-authuser"]).toBe("0");
  });

  it("keeps catalog and radio requests anonymous", async () => {
    accountMock.mockReturnValue("ya29.account-token");

    await postInnertube("next", { videoId: "aaaaaaaaaaa" });

    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers.authorization).toBeUndefined();
    expect(headers["x-goog-authuser"]).toBeUndefined();
  });

  it("re-attests with a fresh visitor session when YouTube asks for a bot check", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "Sign in to confirm you're not a bot" } }), {
          status: 403,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    visitorMock.mockResolvedValueOnce("STALE").mockResolvedValueOnce("FRESH");

    await expect(postInnertube("next", { videoId: "aaaaaaaaaaa" })).resolves.toEqual({ ok: true });

    expect(resetClientVisitorData).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryHeaders = fetchMock.mock.calls[1][1]?.headers as Record<string, string>;
    expect(retryHeaders["x-goog-visitor-id"]).toBe("FRESH");
    const retryBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body)) as {
      context: { client: { visitorData: string } };
    };
    expect(retryBody.context.client.visitorData).toBe("FRESH");
  });

  it("reports the refusal when the re-attested retry is refused too", async () => {
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ error: { message: "Request had invalid authentication credentials" } }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );

    const error = await postInnertube("next", { videoId: "aaaaaaaaaaa" }).catch((err) => err);

    expect(error).toBeInstanceOf(InnertubeError);
    expect((error as InnertubeError).status).toBe(403);
    expect((error as Error).message).toMatch(/invalid authentication credentials/);
  });

  it("does not retry Google's rate-limit interstitial", async () => {
    fetchMock.mockResolvedValue(
      new Response("<html><head><title>Sorry...</title></head></html>", {
        status: 403,
        headers: { "content-type": "text/html" },
      }),
    );

    const error = await postInnertube("next", { videoId: "aaaaaaaaaaa" }).catch((err) => err);

    expect(error).toBeInstanceOf(InnertubeError);
    expect((error as InnertubeError).status).toBe(429);
    expect((error as Error).message).toMatch(/blocking automated requests/);
    expect(resetClientVisitorData).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries anonymously when the account session is rejected", async () => {
    accountMock.mockReturnValue("ya29.revoked");
    fetchMock
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));

    await expect(postInnertube("player", { videoId: "aaaaaaaaaaa" })).resolves.toEqual({ ok: true });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryHeaders = fetchMock.mock.calls[1][1]?.headers as Record<string, string>;
    expect(retryHeaders.authorization).toBeUndefined();
    expect(retryHeaders["x-goog-authuser"]).toBeUndefined();
  });

  it("sends Innertube requests through the platform HTTP layer", async () => {
    await postInnertube("next", { videoId: "aaaaaaaaaaa", playlistId: "RDAMVMaaaaaaaaaaa" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://music.youtube.com/youtubei/v1/next?prettyPrint=false");
    expect(init?.method).toBe("POST");

    const headers = init?.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["x-youtube-client-name"]).toBe("67");
    expect(headers["x-goog-visitor-id"]).toBe("VD123");

    const body = JSON.parse(String(init?.body)) as {
      videoId: string;
      playlistId: string;
      context: { client: { clientName: string; visitorData: string } };
    };
    expect(body.videoId).toBe("aaaaaaaaaaa");
    expect(body.playlistId).toBe("RDAMVMaaaaaaaaaaa");
    expect(body.context.client).toMatchObject({ clientName: "WEB_REMIX", visitorData: "VD123" });
  });

  // YouTube Music is not CORS-enabled: a browser-level fetch from the Android /
  // iOS WebView is blocked before it leaves the page, which killed the radio
  // (and therefore autoplay) queue refill on mobile.
  it("never calls the browser fetch directly", async () => {
    const browserFetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new TypeError("CORS blocked in the WebView"));

    await postInnertube("search", { query: "the weeknd" });

    expect(browserFetch).not.toHaveBeenCalled();
  });

  it("reports an unreachable YouTube Music as an Innertube error", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    const error = await postInnertube("next", { videoId: "aaaaaaaaaaa" }).catch((err) => err);

    expect(error).toBeInstanceOf(InnertubeError);
    expect((error as InnertubeError).status).toBe(0);
    expect((error as Error).message).toMatch(/unreachable/);
  });

  it("keeps the HTTP status of a rejected request", async () => {
    fetchMock.mockResolvedValue(new Response("nope", { status: 503 }));

    await expect(postInnertube("next", { videoId: "aaaaaaaaaaa" })).rejects.toThrow(/HTTP 503/);
  });

  it("rejects an answer that is not JSON", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 200 }));

    await expect(postInnertube("next", { videoId: "aaaaaaaaaaa" })).rejects.toThrow(/invalid JSON/);
  });

  it("propagates cancellation instead of reporting a network error", async () => {
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockRejectedValue(new DOMException("Aborted", "AbortError"));

    await expect(
      postInnertube("next", { videoId: "aaaaaaaaaaa" }, { signal: controller.signal }),
    ).rejects.toThrow(/abort/i);
  });
});
