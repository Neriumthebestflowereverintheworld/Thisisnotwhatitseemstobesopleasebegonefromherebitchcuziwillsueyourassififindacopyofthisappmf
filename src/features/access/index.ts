import { evaluateClientAccess, collectClientSignals } from "./gate";
import { useAccessStore } from "./store";

export { default } from "./BlockedScreen";
export { useAccessStore } from "./store";
export { collectClientSignals, evaluateClientAccess } from "./gate";

/**
 * Boot check: runs the client gate once; if blocked, the verdict lands in
 * the store and the caller should render the blocked screen instead of the
 * app.
 */
export function initAccessGate(): boolean {
  const verdict = evaluateClientAccess(collectClientSignals());
  if (verdict.blocked) {
    useAccessStore.getState().block(verdict);
  }
  return verdict.blocked;
}
