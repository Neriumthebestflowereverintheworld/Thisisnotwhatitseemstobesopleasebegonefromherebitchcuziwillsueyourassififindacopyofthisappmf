/**
 * Node's undici Response rejects status 101 — but the Workers code builds
 * WebSocket upgrade responses as `new Response(null, { status: 101,
 * webSocket })` (see discord-bot/src/bridge.ts). This patch lets that
 * construct succeed and flags the upgrade on the instance; server.js reads
 * `response.__neritiumUpgrade` to complete the real handshake.
 *
 * Must be installed before the worker bundles are imported.
 */

export function installUpgradeResponse(pairClass) {
  // The worker bundles use `new WebSocketPair()` bare (a workerd global).
  if (!globalThis.WebSocketPair) globalThis.WebSocketPair = pairClass;

  const RealResponse = globalThis.Response;

  class UpgradeResponse extends RealResponse {
    constructor(body, init) {
      if (init && init.status === 101) {
        // Real 101s are built by the ws server; here we only carry the pair.
        super(null, { headers: init.headers });
        this.__neritiumUpgrade = {
          status: 101,
          webSocket: init.webSocket,
        };
      } else {
        super(body, init);
      }
    }
  }

  globalThis.Response = UpgradeResponse;
}
