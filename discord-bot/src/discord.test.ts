import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscordApiError, createMessage, upsertStatusMessage } from "./discord";

const TOKEN = "bot-token";
const CHANNEL = "123";

function response(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("discordFetch retry", () => {
  it("rides out a Cloudflare 504 and retries until the call succeeds", async () => {
    const html =
      "<!DOCTYPE html><html><body><h1>504 Gateway Time-out</h1>The server didn't respond in time.</body></html>";
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        return calls < 3 ? response(504, html) : response(200, { id: "m1" });
      }),
    );

    const result = await createMessage(TOKEN, CHANNEL, { content: "hi" });

    expect(result).toEqual({ id: "m1" });
    expect(calls).toBe(3);
  });

  it("strips HTML from error bodies so the log stays readable", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response(504, "<!DOCTYPE html><html><head><title>504</title></head><body>error</body></html>"),
      ),
    );

    const promise = upsertStatusMessage(TOKEN, CHANNEL, "bot", "MARK", {}).then(
      () => "ok",
      (err: unknown) => err,
    );
    await vi.runAllTimersAsync();
    const error = await promise;

    expect(error).toBeInstanceOf(DiscordApiError);
    expect((error as DiscordApiError).message).toContain("504");
    expect((error as DiscordApiError).message).not.toContain("<html");
  });

  it("never retries a 4xx", async () => {
    const fetchImpl = vi.fn(async () => response(403, { message: "Missing Permissions" }));
    vi.stubGlobal("fetch", fetchImpl);

    await expect(createMessage(TOKEN, CHANNEL, { content: "hi" })).rejects.toThrow(
      "Discord API 403",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("waits out a 429 using retry_after without burning attempts", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? response(429, { retry_after: 0.01 })
        : response(200, { id: "m2" });
    });
    vi.stubGlobal("fetch", fetchImpl);

    const result = await createMessage(TOKEN, CHANNEL, { content: "hi" });

    expect(result).toEqual({ id: "m2" });
    expect(calls).toBe(2);
  });

  it("gives up after the attempt budget on a persistent outage", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => response(504, "<html>bad gateway</html>")));

    const promise = createMessage(TOKEN, CHANNEL, { content: "hi" }).then(
      () => "ok" as const,
      (err: unknown) => err,
    );
    await vi.runAllTimersAsync();

    await expect(promise).resolves.toBeInstanceOf(DiscordApiError);
    // 4 real attempts; the 504 path consumes attempts, unlike rate-limit waits.
    expect(vi.mocked(fetch).mock.calls.length).toBe(4);
  });
});
