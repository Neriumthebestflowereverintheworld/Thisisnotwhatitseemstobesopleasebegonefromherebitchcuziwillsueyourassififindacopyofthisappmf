import { useEffect } from "react";
import { pollAnnouncements } from "../lib/announcements";

const POLL_INTERVAL_MS = 10 * 60 * 1000;

/** Null-rendering poller: broadcasts land in the notification center. */
export default function AnnouncementsPoller() {
  useEffect(() => {
    let cancelled = false;
    const run = () => {
      if (!cancelled) void pollAnnouncements();
    };
    run();
    const timer = window.setInterval(run, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);
  return null;
}
