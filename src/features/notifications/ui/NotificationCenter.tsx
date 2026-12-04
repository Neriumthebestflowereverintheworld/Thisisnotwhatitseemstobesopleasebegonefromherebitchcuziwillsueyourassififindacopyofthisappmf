import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  CheckCircleLine,
  Delete2Line,
  Download2Line,
  InformationLine,
  NotificationNewdotLine,
  NotificationLine,
} from "@mingcute/react";
import type { NotificationKind, NotificationRecord } from "../store/notificationStore";
import { unreadCount, useNotificationStore } from "../store/notificationStore";

const KIND_ICON: Record<NotificationKind, typeof InformationLine> = {
  info: InformationLine,
  success: CheckCircleLine,
  error: InformationLine,
  update: Download2Line,
};

const KIND_TINT: Record<NotificationKind, string> = {
  info: "text-text-tertiary",
  success: "text-emerald-400",
  error: "text-red-400",
  update: "text-accent-primary",
};

function timeAgo(ts: number, now: number): string {
  const seconds = Math.max(1, Math.round((now - ts) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

function NotificationRow({
  item,
  onRead,
}: {
  item: NotificationRecord;
  onRead: (id: string) => void;
}) {
  const Icon = KIND_ICON[item.kind] ?? InformationLine;
  return (
    <button
      type="button"
      onClick={() => onRead(item.id)}
      className={`flex w-full items-start gap-[10px] rounded-[10px] px-[10px] py-[9px] text-left transition-colors hover:bg-bg-hover ${
        item.read ? "" : "bg-bg-hover/50"
      }`}
    >
      <span className={`mt-[1px] shrink-0 ${KIND_TINT[item.kind] ?? ""}`}>
        <Icon size={17} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-text-primary">{item.title}</span>
        {item.body ? (
          <span className="mt-[1px] line-clamp-2 block text-[12px] leading-snug text-text-tertiary">
            {item.body}
          </span>
        ) : null}
      </span>
      {!item.read ? <span className="mt-[6px] h-[7px] w-[7px] shrink-0 rounded-full bg-accent-primary" /> : null}
    </button>
  );
}

/** Live "time ago" refresh + shared store data for bell and panel. */
function useNotificationData(active: boolean) {
  const items = useNotificationStore((s) => s.items);
  const markRead = useNotificationStore((s) => s.markRead);
  const markAllRead = useNotificationStore((s) => s.markAllRead);
  const clear = useNotificationStore((s) => s.clear);
  const [now, setNow] = useState(() => Date.now());
  const unread = useMemo(() => unreadCount(items), [items]);

  useEffect(() => {
    if (!active) return;
    const tick = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(tick);
  }, [active]);

  return { items, unread, markRead, markAllRead, clear, now };
}

/**
 * The bell button. Standalone so the phone dock can render it inside the bar
 * while the panel lives one level up (the dock's backdrop-filter would trap
 * the panel's fixed positioning inside its own stacking context).
 */
export function NotificationBell({
  open,
  onClick,
  className = "",
}: {
  open: boolean;
  onClick: () => void;
  className?: string;
}) {
  const items = useNotificationStore((s) => s.items);
  const unread = useMemo(() => unreadCount(items), [items]);
  return (
    <button
      type="button"
      aria-label="Notifications"
      aria-expanded={open}
      onClick={onClick}
      className={`relative inline-flex h-[44px] w-[44px] cursor-pointer items-center justify-center rounded-[12px] border-0 bg-transparent p-0 transition-[background-color,color,transform] duration-150 ease-[var(--motion-ease)] hover:bg-bg-hover active:scale-[0.94] ${className}`}
    >
      {unread > 0 ? (
        <NotificationNewdotLine size={20} className="text-text-secondary" />
      ) : (
        <NotificationLine size={20} className="text-text-secondary" />
      )}
      {unread > 0 ? (
        <span className="absolute right-[9px] top-[9px] flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-accent-primary px-[4px] text-[9px] font-bold leading-none text-bg-canvas">
          {unread > 9 ? "9+" : unread}
        </span>
      ) : null}
    </button>
  );
}

/**
 * The history panel. `variant="sidebar"` anchors it next to the desktop
 * sidebar's bell; `variant="dock"` centers it above the phone's nav bar.
 */
export function NotificationPanel({
  open,
  onClose,
  variant = "sidebar",
}: {
  open: boolean;
  onClose: () => void;
  variant?: "sidebar" | "dock";
}) {
  const { items, unread, markRead, markAllRead, clear, now } = useNotificationData(open);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.("[data-notification-bell]")) return;
      onClose();
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          initial={{ opacity: 0, y: 6, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 6, scale: 0.98 }}
          transition={{ duration: 0.14, ease: [0.32, 0.72, 0, 1] }}
          className={
            variant === "dock"
              ? "fixed bottom-[calc(max(env(safe-area-inset-bottom),var(--inset-bottom,0px))+170px)] left-1/2 z-[80] flex max-h-[440px] w-[calc(100vw-24px)] max-w-[340px] -translate-x-1/2 flex-col overflow-hidden rounded-[14px] border border-border-primary/70 bg-bg-surface shadow-e3"
              : "fixed bottom-[14px] left-[66px] z-[80] flex max-h-[460px] w-[340px] flex-col overflow-hidden rounded-[14px] border border-border-primary/70 bg-bg-surface shadow-e3"
          }
          role="dialog"
          aria-label="Notifications"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-border-primary/50 px-[14px] py-[10px]">
            <span className="text-[13px] font-semibold text-text-primary">
              Notifications
              {unread > 0 ? <span className="ml-[7px] text-[11px] font-medium text-text-tertiary">{unread} new</span> : null}
            </span>
            <span className="flex items-center gap-[2px]">
              {unread > 0 ? (
                <button
                  type="button"
                  aria-label="Mark all read"
                  onClick={markAllRead}
                  className="rounded-[8px] p-[6px] text-text-tertiary transition-colors hover:bg-bg-hover hover:text-text-primary"
                >
                  <CheckCircleLine size={15} />
                </button>
              ) : null}
              {items.length > 0 ? (
                <button
                  type="button"
                  aria-label="Clear all notifications"
                  onClick={clear}
                  className="rounded-[8px] p-[6px] text-text-tertiary transition-colors hover:bg-bg-hover hover:text-text-primary"
                >
                  <Delete2Line size={15} />
                </button>
              ) : null}
            </span>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-[6px]">
            {items.length === 0 ? (
              <p className="px-[10px] py-[26px] text-center text-[12px] text-text-tertiary">
                Nothing here yet — update and connection news will show up.
              </p>
            ) : (
              items.map((item) => <NotificationRow key={item.id} item={item} onRead={markRead} />)
            )}
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/**
 * The sidebar's bell + panel (desktop). The phone dock composes
 * NotificationBell + NotificationPanel itself so the panel can escape the
 * dock's stacking context.
 */
export default function NotificationCenter() {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative" data-notification-bell>
      <NotificationBell open={open} onClick={() => setOpen((v) => !v)} />
      <NotificationPanel open={open} onClose={() => setOpen(false)} variant="sidebar" />
    </div>
  );
}
