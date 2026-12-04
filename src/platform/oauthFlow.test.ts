import { describe, expect, it, vi } from "vitest";
import {
  refreshOAuthTokens,
  runOAuthFlow,
  type NativeOAuthPort,
  type OAuthProviderConfig,
} from "./oauthFlow";

const TEST_CONFIG: OAuthProviderConfig = {
  id: "google",
  authorizeUrl: "https://accounts.example.test/authorize",
  tokenUrl: "https://accounts.example.test/token",
  clientId: "client-123",
  clientSecret: "secret-456",
  scopes: "scope-a scope-b",
  redirectPort: 43822,
  redirectPath: "/callback",
  extraAuthorizeParams: { access_type: "offline", prompt: "consent" },
};

interface FakePort {
  port: NativeOAuthPort;
  openedUrl: { value: string };
  cancelled: string[];
}

/** A port whose browser immediately "completes" the flow with `query`. */
function fakePort(queryFor: (url: string) => string): FakePort {
  const openedUrl = { value: "" };
  const cancelled: string[] = [];
  let resolve!: (query: string) => void;
  let reject!: (error: Error) => void;
  const port: NativeOAuthPort = {
    openExternal: (url) => {
      openedUrl.value = url;
      resolve(queryFor(url));
    },
    awaitCallback: () =>
      new Promise<string>((res, rej) => {
        resolve = res;
        reject = rej;
      }),
    cancel: (requestId) => {
      cancelled.push(requestId);
    },
  };
  void reject;
  return { port, openedUrl, cancelled };
}

function fakeFetch(payload: unknown, status = 200): { impl: typeof fetch; calls: URLSearchParams[] } {
  const calls: URLSearchParams[] = [];
  const impl = (async (_url: unknown, init?: { body?: string }) => {
    calls.push(new URLSearchParams(init?.body ?? ""));
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const TOKEN_RESPONSE = {
  access_token: "at-1",
  refresh_token: "rt-1",
  expires_in: 3600,
  scope: "scope-a scope-b",
};

describe("runOAuthFlow", () => {
  it("opens the authorize URL with PKCE and exchanges the code", async () => {
    const { impl, calls } = fakeFetch(TOKEN_RESPONSE);
    const { port, openedUrl } = fakePort((url) => {
      const state = new URL(url).searchParams.get("state") ?? "";
      return `code=the-code&state=${encodeURIComponent(state)}`;
    });

    const tokens = await runOAuthFlow(TEST_CONFIG, port, impl);

    const authorize = new URL(openedUrl.value);
    expect(authorize.origin + authorize.pathname).toBe("https://accounts.example.test/authorize");
    expect(authorize.searchParams.get("client_id")).toBe("client-123");
    expect(authorize.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:43822/callback");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("code_challenge")).toBeTruthy();
    expect(authorize.searchParams.get("access_type")).toBe("offline");
    expect(authorize.searchParams.get("scope")).toBe("scope-a scope-b");

    expect(calls).toHaveLength(1);
    const body = calls[0];
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("the-code");
    expect(body.get("client_id")).toBe("client-123");
    expect(body.get("client_secret")).toBe("secret-456");
    expect(body.get("redirect_uri")).toBe("http://127.0.0.1:43822/callback");
    // The verifier must be present and not equal to the challenge.
    expect(body.get("code_verifier")).toBeTruthy();
    expect(body.get("code_verifier")).not.toBe(authorize.searchParams.get("code_challenge"));

    expect(tokens).toMatchObject({
      accessToken: "at-1",
      refreshToken: "rt-1",
      scope: "scope-a scope-b",
    });
    expect(tokens.expiresAt).toBeGreaterThan(Date.now());
  });

  it("rejects when the callback state does not match", async () => {
    const { impl } = fakeFetch(TOKEN_RESPONSE);
    const { port } = fakePort(() => "code=the-code&state=someone-elses-state");

    await expect(runOAuthFlow(TEST_CONFIG, port, impl)).rejects.toThrow(/unexpected state/i);
  });

  it("rejects with the provider error from the callback", async () => {
    const { impl } = fakeFetch(TOKEN_RESPONSE);
    const { port } = fakePort(() => "error=access_denied&state=whatever");

    await expect(runOAuthFlow(TEST_CONFIG, port, impl)).rejects.toThrow(/access_denied/);
  });

  it("fails clearly when the client id is not configured", async () => {
    const { impl } = fakeFetch(TOKEN_RESPONSE);
    const { port } = fakePort(() => "");

    await expect(
      runOAuthFlow({ ...TEST_CONFIG, clientId: "" }, port, impl),
    ).rejects.toThrow(/not configured/i);
  });
});

describe("refreshOAuthTokens", () => {
  it("posts the refresh grant and maps the response", async () => {
    const { impl, calls } = fakeFetch({ ...TOKEN_RESPONSE, refresh_token: "" });

    const tokens = await refreshOAuthTokens(TEST_CONFIG, "rt-old", impl);

    expect(calls[0].get("grant_type")).toBe("refresh_token");
    expect(calls[0].get("refresh_token")).toBe("rt-old");
    expect(tokens.accessToken).toBe("at-1");
    // Google omits the refresh token on refresh; the old one is kept by callers.
    expect(tokens.refreshToken).toBe("");
  });

  it("surfaces provider errors", async () => {
    const { impl } = fakeFetch({ error: "invalid_grant" }, 400);

    await expect(refreshOAuthTokens(TEST_CONFIG, "rt-old", impl)).rejects.toThrow(/invalid_grant/);
  });
});
