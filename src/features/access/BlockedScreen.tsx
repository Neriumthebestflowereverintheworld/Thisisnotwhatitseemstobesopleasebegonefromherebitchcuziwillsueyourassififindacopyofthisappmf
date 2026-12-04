import { useEffect, useState } from "react";
import logo from "@/assets/logo.svg";
import { useAccessStore } from "./store";
import { closeApp, selfUninstall } from "./uninstall";

const COUNTDOWN_SECONDS = 60;

/**
 * Shown when the access gate blocks the session (region or VPN). The message
 * stays up for a minute, then the app removes itself from the machine —
 * app data is untouched, only the installed binaries.
 */
export default function BlockedScreen() {
  const verdict = useAccessStore((s) => s.verdict);
  const [seconds, setSeconds] = useState(COUNTDOWN_SECONDS);
  const [fired, setFired] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSeconds((s) => (s > 0 ? s - 1 : 0));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (seconds > 0 || fired || !verdict) return;
    setFired(true);
    void selfUninstall().then((started) => {
      if (!started) closeApp();
    });
  }, [seconds, fired, verdict]);

  const reason = verdict?.reason === "vpn"
    ? "Neritium is not available through VPN or proxy connections."
    : "Neritium is not available in your region.";

  return (
    <div
      data-theme="dark"
      className="dark relative flex h-screen w-screen flex-col items-center justify-center gap-5 bg-bg-canvas p-8 text-center"
    >
      <img src={logo} alt="Neritium" className="h-16 w-16 opacity-80" draggable={false} />
      <h1 className="m-0 text-[19px] font-semibold text-text-primary">Neritium</h1>
      <p className="m-0 max-w-[420px] text-[14px] leading-relaxed text-text-secondary">{reason}</p>
      <p className="m-0 text-[12px] text-text-tertiary" role="timer" aria-live="polite">
        {seconds > 0 ? `Closing in ${seconds}s` : "Closing…"}
      </p>
    </div>
  );
}
