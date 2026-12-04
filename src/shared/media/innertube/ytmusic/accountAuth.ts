/**
 * Account token for InnerTube playback.
 *
 * When the user connects their Google account, its access token is offered to
 * the player requests so playability is resolved from the account: age-gated,
 * region-locked or otherwise restricted tracks become available. The provider
 * is registered by the Google account service (`googleAccount.ts`); without a
 * connected account everything stays anonymous, exactly like before.
 *
 * The getter is synchronous because request headers are built synchronously;
 * a stale token simply yields `null` (anonymous playback) while the account
 * service refreshes in the background.
 */

let provider: (() => string | null) | null = null;

export function setAccountAccessTokenProvider(getToken: () => string | null): void {
  provider = getToken;
}

export function getAccountAccessToken(): string | null {
  try {
    return provider?.() ?? null;
  } catch {
    return null;
  }
}
