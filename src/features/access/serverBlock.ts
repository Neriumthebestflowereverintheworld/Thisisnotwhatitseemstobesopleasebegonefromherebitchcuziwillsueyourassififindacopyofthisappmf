import { serverBlockVerdict } from "./gate";
import { useAccessStore } from "./store";

/**
 * Called by the API client when the edge answers 403 with an access marker.
 * Flips the gate so the blocked screen (and its countdown) takes over the UI.
 */
export function noteServerBlock(code: "region_blocked" | "vpn_blocked"): void {
  useAccessStore.getState().block(serverBlockVerdict(code));
}
