import { useEffect, useRef } from "react";
import { useToast } from "@/shared/ui";
import type { ToastVariant } from "@/shared/ui/Toast";
import { useNotificationStore } from "../store/notificationStore";
import { playNotificationSound } from "../lib/chime";

const TOAST_VARIANT: Record<string, ToastVariant> = {
  info: "info",
  success: "checkmark",
  error: "error",
  update: "info",
};

/**
 * Plays the chime and shows a toast for every notification the moment it is
 * pushed. The notification center keeps the history; this bridge is the
 * "poke the user right now" half.
 */
export default function NotificationToasts() {
  const { toast } = useToast();
  const revision = useNotificationStore((s) => s.revision);
  const latest = useNotificationStore((s) => s.items[0]);
  const toastsEnabled = useNotificationStore((s) => s.toastsEnabled);
  const soundEnabled = useNotificationStore((s) => s.soundEnabled);
  const soundVolume = useNotificationStore((s) => s.soundVolume);

  // skip the rehydrated backlog on startup — only live pushes are announced
  const firstRun = useRef(true);
  const announced = useRef<string | null>(null);

  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      announced.current = latest?.id ?? null;
      return;
    }
    if (!latest || announced.current === latest.id) return;
    announced.current = latest.id;

    if (latest.silent) return;
    if (soundEnabled) playNotificationSound(latest.kind, soundVolume);
    if (!toastsEnabled) return;
    toast(latest.title, TOAST_VARIANT[latest.kind] ?? "info", {
      description: latest.body,
      duration: 6000,
    });
  }, [revision, latest, soundEnabled, soundVolume, toastsEnabled, toast]);

  return null;
}
