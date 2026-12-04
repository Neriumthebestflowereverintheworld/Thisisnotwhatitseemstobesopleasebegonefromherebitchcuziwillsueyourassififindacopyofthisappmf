/** Self-removal after the countdown (packaged Windows builds only). */
export async function selfUninstall(): Promise<boolean> {
  const electron = (window as unknown as { neritiumElectron?: { selfUninstall?: () => Promise<boolean> } })
    .neritiumElectron;
  if (electron?.selfUninstall) {
    try {
      return await electron.selfUninstall();
    } catch {
      return false;
    }
  }
  return false;
}

/** Fallback when uninstalling is impossible: just close. */
export function closeApp(): void {
  try {
    window.close();
  } catch {
    /* no-op */
  }
}
