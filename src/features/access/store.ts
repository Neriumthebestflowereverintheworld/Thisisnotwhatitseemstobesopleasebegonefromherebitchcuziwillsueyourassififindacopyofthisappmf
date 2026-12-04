import { create } from "zustand";
import type { AccessVerdict } from "./gate";

interface AccessState {
  verdict: AccessVerdict | null;
  block: (verdict: AccessVerdict) => void;
}

/**
 * Set once by the boot gate or when the server answers 403 region/VPN.
 * Once set it never clears — a blocked session stays blocked.
 */
export const useAccessStore = create<AccessState>((set) => ({
  verdict: null,
  block: (verdict) => set({ verdict }),
}));
