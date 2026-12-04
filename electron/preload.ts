import { contextBridge, ipcRenderer } from "electron";
import type { AuthRefreshResult, StoredAuthSession } from "./auth-session-store";
import { startPoTokenWorker } from "./potoken-preload";
import type { MainNetResult } from "./netdiag";
import type { LanDiscoveredHost, LanHostInfo } from "./lan";

export interface DeeplinkTarget {
  type:
    | "artist"
    | "album"
    | "playlist"
    | "track"
    | "reset-password"
    /** assistant voice query ("play <something>") — id is the search text */
    | "search";
  id: string;
}

export interface ElectronCacheStats {
  cacheSize: number;
  httpCacheSize: number;
  codeCacheSize: number;
  serviceWorkerSize: number;
  indexedDbSize: number;
  localStorageSize: number;
  blobStorageSize: number;
  cachePath: string;
}

export interface UpdateInfo {
  version: string;
  releaseNotes?: string;
  releaseDate?: string;
}

export interface UpdateDownloadProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface WindowState {
  isMaximized: boolean;
  isFullScreen: boolean;
  isVisible?: boolean;
}

export interface NeritiumElectronApi {
  platform: string;
  isHyprland: boolean;
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  toggleFullScreen: () => Promise<void>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  isFullScreen: () => Promise<boolean>;
  onWindowStateChange: (cb: (state: WindowState) => void) => () => void;
  onWindowRestored?: (cb: () => void) => () => void;
  onWindowMinimized?: (cb: () => void) => () => void;
  dragStart: () => void;
  dragMove: (deltaX: number, deltaY: number) => void;
  dragEnd: () => void;
  signMonitorRequest: (input: { method: string; path: string; body?: string | null; timestamp?: number }) => Promise<{
    signature?: string;
    timestamp?: number;
    nonce?: string;
    error?: string;
  }>;
  syncServerTime: (dateHeaderOrMs: string | number) => Promise<number>;
  getServerTimeOffset: () => Promise<number>;
  signCoverUrl: (payload: string) => Promise<string>;
  signRawPayload: (payload: number[] | Uint8Array) => Promise<string>;
  /** Desktop-only: connect the user's own Spotify account (OAuth PKCE). */
  spotifyConnect?: () => Promise<
    | { ok: true; tokens: { accessToken: string; refreshToken: string; expiresAt: number; scope: string } }
    | { ok: false; error: string }
  >;
  spotifyRefresh?: (refreshToken: string) => Promise<
    | { ok: true; tokens: { accessToken: string; refreshToken: string; expiresAt: number; scope: string } }
    | { ok: false; error: string }
  >;
  /** Desktop-only: connect the user's own Google/YouTube account (OAuth PKCE). */
  googleConnect?: () => Promise<
    | { ok: true; tokens: { accessToken: string; refreshToken: string; expiresAt: number; scope: string } }
    | { ok: false; error: string }
  >;
  googleRefresh?: (refreshToken: string) => Promise<
    | { ok: true; tokens: { accessToken: string; refreshToken: string; expiresAt: number; scope: string } }
    | { ok: false; error: string }
  >;
  /**
   * Encrypted-at-rest copy of the Google session (main process, OS keychain).
   * Absent on hosts without durable storage.
   */
  googleSessionLoad?: () => Promise<
    { accessToken: string; refreshToken: string; expiresAt: number } | null
  >;
  googleSessionSave?: (session: {
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
  }) => Promise<boolean>;
  googleSessionClear?: () => Promise<boolean>;
  /** In-app plugin authoring: user scripts hosted as local addon endpoints. */
  userPluginsBase?: () => Promise<string>;
  userPluginsList?: () => Promise<
    Array<{ id: string; name: string; version: string; description?: string; script: string; updatedAt: number }>
  >;
  userPluginsGet?: (id: string) => Promise<
    { id: string; name: string; version: string; description?: string; script: string; updatedAt: number } | null
  >;
  userPluginsSave?: (def: {
    id: string;
    name: string;
    version: string;
    description?: string;
    script: string;
  }) => Promise<{ id: string; name: string; version: string; description?: string; script: string; updatedAt: number }>;
  userPluginsDelete?: (id: string) => Promise<boolean>;
  /** Stem cache: local files under userData, downloaded once per track. */
  stemsCached?: (trackId: string) => Promise<{ name: string; path: string }[]>;
  stemsEnsure?: (
    trackId: string,
    stems: { name: string; url: string }[],
  ) => Promise<
    | { ok: true; stems: { name: string; path: string }[]; cached: string[]; downloaded: string[] }
    | { ok: false; error: string }
  >;
  stemsClear?: (trackId?: string) => Promise<boolean>;
  /** Desktop-only: resolves a track through a locally installed yt-dlp. */
  ytdlpResolve?: (videoId: string) => Promise<
    | {
        ok: true;
        stream: {
          url: string;
          mimeType: string;
          codec?: string;
          bitrate?: number;
          expiresAtMs: number | null;
        };
      }
    | { ok: false; error: string }
  >;
  /** Separates through Demucs in the main process and caches the four stems. */
  stemsSeparate?: (
    trackId: string,
    audioUrl: string,
    endpoint?: string,
  ) => Promise<
    { ok: true; stems: { name: string; path: string }[] } | { ok: false; error: string }
  >;
  authSession?: {
    get: () => StoredAuthSession | null;
    set: (next: { accessToken: string; refreshToken: string } | null) => Promise<StoredAuthSession | null>;
    refresh: (input: { apiBaseUrl: string; refreshToken?: string }) => Promise<AuthRefreshResult>;
    onChange: (cb: (session: StoredAuthSession | null) => void) => () => void;
  };
  onDeeplink: (cb: (target: DeeplinkTarget) => void) => () => void;
  diagnoseNetwork: (hosts: string[]) => Promise<MainNetResult>;
  openDownloads: (customPath?: string) => Promise<boolean>;
  openExportFolder: (customPath?: string) => Promise<boolean>;
  saveDump: (input: { filename: string; content: string }) => Promise<{
    success: boolean;
    filePath?: string;
    canceled?: boolean;
    error?: string;
  }>;
  setAppIcon: (
    dataUrl: string,
    options?: { isDefault?: boolean; variant?: string },
  ) => Promise<void>;
  getAppVersion: () => Promise<string>;
  getCacheStats: () => Promise<ElectronCacheStats>;
  openCacheFolder: () => Promise<boolean>;
  clearCoversCache: () => Promise<boolean>;
  clearAudioCache: (clearEntireDb?: boolean) => Promise<boolean>;
  clearHttpCache: () => Promise<boolean>;
  checkForUpdates: () => Promise<{ available: boolean; version?: string; releaseNotes?: string; error?: string }>;
  /** Access-gate self-removal (Windows packaged builds only). */
  selfUninstall: () => Promise<boolean>;
  downloadUpdate: () => Promise<{ success: boolean; error?: string }>;
  quitAndInstall: () => Promise<boolean>;
  onUpdateAvailable: (cb: (info: UpdateInfo) => void) => () => void;
  onUpdateDownloadProgress: (cb: (progress: UpdateDownloadProgress) => void) => () => void;
  onUpdateDownloaded: (cb: (info: { version: string }) => void) => () => void;
  onUpdateError: (cb: (err: { message: string }) => void) => () => void;
  // OTA Frontend Bundle Updater
  bundleCheck: () => Promise<{ available: boolean; manifest?: any; reason?: string }>;
  bundleDownloadAndInstall: (manifest: any) => Promise<{ success: boolean; error?: string }>;
  bundleHotSwap: () => Promise<boolean>;
  bundleRollback: () => Promise<boolean>;
  bundleGetStatus: () => Promise<{
    appVersion: string;
    bundleVersion: string;
    isOta: boolean;
    sha256: string | null;
    effectivePath: string;
  }>;
  onBundleAvailable: (cb: (manifest: any) => void) => () => void;
  onBundleDownloadProgress: (cb: (progress: { percent: number; transferred: number; total: number }) => void) => () => void;
  onBundleReady: (cb: (state: any) => void) => () => void;
  onBundleStamp: (cb: (line: string) => void) => () => void;
  touchbarUpdateState: (state: any) => void;
  onTouchBarAction: (cb: (action: any) => void) => () => void;
  sendTouchBarAction: (action: any) => void;
  getTouchBarInitialState: () => Promise<any>;
  onTouchBarRequestSync: (cb: () => void) => () => void;
  overlayUpdateState: (state: any) => void;
  overlayReady?: () => void;
  onOverlayAction: (cb: (action: any) => void) => () => void;
  sendOverlayAction: (action: any) => void;
  toggleOverlay: () => Promise<boolean>;
  isOverlayOpen: () => Promise<boolean>;
  closeOverlay: () => void;
  onOverlayState: (cb: (state: any) => void) => () => void;
  getOverlayInitialState: () => Promise<any>;
  updateOverlaySettings: (settings: any) => void;
  pauseOverlayShortcuts: (paused: boolean) => void;
  onOverlaySettingsChanged: (cb: (settings: any) => void) => () => void;
  onOverlayVisibility: (cb: (visible: boolean) => void) => () => void;
  setOverlayAuthenticated?: (authenticated: boolean) => void;
  discordUpdateState: (state: any) => void;
  discordUpdateSettings: (settings: any) => void;
  getDiscordStatus: () => Promise<{ connected: boolean; username?: string }>;
  discoverLanHosts?: () => Promise<LanDiscoveredHost[]>;
  startLanHost?: (name: string, offer: string) => Promise<LanHostInfo>;
  stopLanHost?: () => Promise<void>;
  onLanAnswer?: (cb: (answer: string) => void) => () => void;
  mintPoToken: (identifier: string) => Promise<string>;
}

const isHyprland = Boolean(
  process.env.HYPRLAND_INSTANCE_SIGNATURE ||
  process.env.XDG_CURRENT_DESKTOP?.toLowerCase().includes("hyprland") ||
  process.env.XDG_SESSION_DESKTOP?.toLowerCase().includes("hyprland"),
);

const api: NeritiumElectronApi = {
  platform: process.platform,
  isHyprland,
  minimize: () => ipcRenderer.invoke("window:minimize"),
  toggleMaximize: () => ipcRenderer.invoke("window:toggle-maximize"),
  toggleFullScreen: () => ipcRenderer.invoke("window:toggle-fullscreen"),
  close: () => ipcRenderer.invoke("window:close"),
  isMaximized: () => ipcRenderer.invoke("window:is-maximized"),
  isFullScreen: () => ipcRenderer.invoke("window:is-fullscreen"),
  onWindowStateChange: (cb) => {
    const listener = (_event: unknown, state: WindowState) => cb(state);
    ipcRenderer.on("window:state-changed", listener);
    return () => {
      ipcRenderer.removeListener("window:state-changed", listener);
    };
  },
  onWindowRestored: (cb) => {
    const listener = () => cb();
    ipcRenderer.on("window:restored", listener);
    return () => {
      ipcRenderer.removeListener("window:restored", listener);
    };
  },
  onWindowMinimized: (cb) => {
    const listener = () => cb();
    ipcRenderer.on("window:minimized", listener);
    return () => {
      ipcRenderer.removeListener("window:minimized", listener);
    };
  },
  dragStart: () => {
    ipcRenderer.send("window:drag-start");
  },
  dragMove: (deltaX: number, deltaY: number) => {
    ipcRenderer.send("window:drag-move", { deltaX, deltaY });
  },
  dragEnd: () => {
    ipcRenderer.send("window:drag-end");
  },
  signMonitorRequest: (input) => ipcRenderer.invoke("signer:sign-monitor-request", input),
  syncServerTime: (dateHeaderOrMs) => ipcRenderer.invoke("signer:sync-time", dateHeaderOrMs),
  getServerTimeOffset: () => ipcRenderer.invoke("signer:get-time-offset"),
  signCoverUrl: (payload) => ipcRenderer.invoke("signer:sign-cover-url", payload),
  signRawPayload: (payload) => ipcRenderer.invoke("signer:sign-raw-payload", payload),
  spotifyConnect: () => ipcRenderer.invoke("spotify:connect"),
  spotifyRefresh: (refreshToken) => ipcRenderer.invoke("spotify:refresh", refreshToken),
  googleConnect: () => ipcRenderer.invoke("google:connect"),
  googleRefresh: (refreshToken) => ipcRenderer.invoke("google:refresh", refreshToken),
  googleSessionLoad: () => ipcRenderer.invoke("google:session:load"),
  googleSessionSave: (session) => ipcRenderer.invoke("google:session:save", session),
  googleSessionClear: () => ipcRenderer.invoke("google:session:clear"),
  userPluginsBase: () => ipcRenderer.invoke("plugins:base"),
  userPluginsList: () => ipcRenderer.invoke("plugins:list"),
  userPluginsGet: (id) => ipcRenderer.invoke("plugins:get", id),
  userPluginsSave: (def) => ipcRenderer.invoke("plugins:save", def),
  userPluginsDelete: (id) => ipcRenderer.invoke("plugins:delete", id),
  stemsCached: (trackId) => ipcRenderer.invoke("stems:cached", trackId),
  stemsEnsure: (trackId, stems) => ipcRenderer.invoke("stems:ensure", trackId, stems),
  stemsClear: (trackId) => ipcRenderer.invoke("stems:clear", trackId),
  stemsSeparate: (trackId, audioUrl, endpoint) =>
    ipcRenderer.invoke("stems:separate", trackId, audioUrl, endpoint),
  ytdlpResolve: (videoId) => ipcRenderer.invoke("ytdlp:resolve", videoId),
  authSession: {
    get: () => ipcRenderer.sendSync("auth:get-session") ?? null,
    set: (next) => ipcRenderer.invoke("auth:set-session", next),
    refresh: (input) => ipcRenderer.invoke("auth:refresh", input),
    onChange: (cb) => {
      const listener = (_event: unknown, session: StoredAuthSession | null) => cb(session);
      ipcRenderer.on("auth:session-changed", listener);
      return () => {
        ipcRenderer.removeListener("auth:session-changed", listener);
      };
    },
  },
  diagnoseNetwork: (hosts) => ipcRenderer.invoke("net:diagnose", hosts),
  openDownloads: (customPath) => ipcRenderer.invoke("shell:open-downloads", customPath),
  openExportFolder: (customPath) => ipcRenderer.invoke("shell:open-export-folder", customPath),
  saveDump: (input) => ipcRenderer.invoke("dialog:save-dump", input),
  setAppIcon: (dataUrl, options) =>
    ipcRenderer.invoke("app:set-icon", dataUrl, options),
  getAppVersion: () => ipcRenderer.invoke("app:get-version"),
  getCacheStats: () => ipcRenderer.invoke("storage:get-cache-stats"),
  openCacheFolder: () => ipcRenderer.invoke("shell:open-cache-folder"),
  clearCoversCache: () => ipcRenderer.invoke("storage:clear-covers-cache"),
  clearAudioCache: (clearEntireDb?: boolean) => ipcRenderer.invoke("storage:clear-audio-cache", clearEntireDb),
  clearHttpCache: () => ipcRenderer.invoke("storage:clear-http-cache"),
  checkForUpdates: () => ipcRenderer.invoke("updater:check-for-updates"),
  selfUninstall: () => ipcRenderer.invoke("app:self-uninstall"),
  downloadUpdate: () => ipcRenderer.invoke("updater:download-update"),
  quitAndInstall: () => ipcRenderer.invoke("updater:quit-and-install"),
  onUpdateAvailable: (cb) => {
    const listener = (_event: unknown, info: UpdateInfo) => cb(info);
    ipcRenderer.on("updater:update-available", listener);
    return () => {
      ipcRenderer.removeListener("updater:update-available", listener);
    };
  },
  onUpdateDownloadProgress: (cb) => {
    const listener = (_event: unknown, progress: UpdateDownloadProgress) => cb(progress);
    ipcRenderer.on("updater:download-progress", listener);
    return () => {
      ipcRenderer.removeListener("updater:download-progress", listener);
    };
  },
  onUpdateDownloaded: (cb) => {
    const listener = (_event: unknown, info: { version: string }) => cb(info);
    ipcRenderer.on("updater:update-downloaded", listener);
    return () => {
      ipcRenderer.removeListener("updater:update-downloaded", listener);
    };
  },
  onUpdateError: (cb) => {
    const listener = (_event: unknown, err: { message: string }) => cb(err);
    ipcRenderer.on("updater:error", listener);
    return () => {
      ipcRenderer.removeListener("updater:error", listener);
    };
  },
  // OTA Frontend Bundle Updater
  bundleCheck: () => ipcRenderer.invoke("bundle:check"),
  bundleDownloadAndInstall: (manifest) => ipcRenderer.invoke("bundle:download-and-install", manifest),
  bundleHotSwap: () => ipcRenderer.invoke("bundle:hot-swap"),
  bundleRollback: () => ipcRenderer.invoke("bundle:rollback"),
  bundleGetStatus: () => ipcRenderer.invoke("bundle:get-status"),
  onBundleAvailable: (cb) => {
    const listener = (_event: unknown, manifest: any) => cb(manifest);
    ipcRenderer.on("bundle:available", listener);
    return () => {
      ipcRenderer.removeListener("bundle:available", listener);
    };
  },
  onBundleDownloadProgress: (cb) => {
    const listener = (_event: unknown, progress: any) => cb(progress);
    ipcRenderer.on("bundle:download-progress", listener);
    return () => {
      ipcRenderer.removeListener("bundle:download-progress", listener);
    };
  },
  onBundleReady: (cb) => {
    const listener = (_event: unknown, state: any) => cb(state);
    ipcRenderer.on("bundle:ready", listener);
    return () => {
      ipcRenderer.removeListener("bundle:ready", listener);
    };
  },
  onBundleStamp: (cb) => {
    const listener = (_event: unknown, line: string) => cb(line);
    ipcRenderer.on("bundle:stamp", listener);
    return () => {
      ipcRenderer.removeListener("bundle:stamp", listener);
    };
  },
  onDeeplink: (cb) => {
    const listener = (_event: unknown, target: DeeplinkTarget) => cb(target);
    ipcRenderer.on("deeplink:open", listener);
    return () => {
      ipcRenderer.removeListener("deeplink:open", listener);
    };
  },
  touchbarUpdateState: (state) => {
    ipcRenderer.send("touchbar:update-state", state);
  },
  onTouchBarAction: (cb) => {
    const listener = (_event: unknown, action: any) => cb(action);
    ipcRenderer.on("touchbar:action", listener);
    return () => {
      ipcRenderer.removeListener("touchbar:action", listener);
    };
  },
  sendTouchBarAction: (action) => {
    ipcRenderer.send("touchbar:send-action", action);
  },
  getTouchBarInitialState: () => ipcRenderer.invoke("touchbar:get-initial-state"),
  onTouchBarRequestSync: (cb) => {
    const listener = () => cb();
    ipcRenderer.on("touchbar:request-sync", listener);
    return () => {
      ipcRenderer.removeListener("touchbar:request-sync", listener);
    };
  },
  overlayReady: () => {
    ipcRenderer.send("overlay:ready");
  },
  overlayUpdateState: (state) => {
    ipcRenderer.send("overlay:update-state", state);
  },
  onOverlayAction: (cb) => {
    const listener = (_event: unknown, action: any) => cb(action);
    ipcRenderer.on("overlay:action", listener);
    return () => {
      ipcRenderer.removeListener("overlay:action", listener);
    };
  },
  sendOverlayAction: (action) => {
    ipcRenderer.send("overlay:send-action", action);
  },
  toggleOverlay: () => ipcRenderer.invoke("overlay:toggle"),
  isOverlayOpen: () => ipcRenderer.invoke("overlay:is-open"),
  closeOverlay: () => {
    ipcRenderer.send("overlay:close");
  },
  onOverlayState: (cb) => {
    const listener = (_event: unknown, state: any) => cb(state);
    ipcRenderer.on("overlay:state", listener);
    return () => {
      ipcRenderer.removeListener("overlay:state", listener);
    };
  },
  getOverlayInitialState: () => ipcRenderer.invoke("overlay:get-initial-state"),
  updateOverlaySettings: (settings) => {
    ipcRenderer.send("overlay:update-settings", settings);
  },
  pauseOverlayShortcuts: (paused) => {
    ipcRenderer.send("overlay:pause-shortcuts", paused);
  },
  onOverlaySettingsChanged: (cb) => {
    const listener = (_event: unknown, settings: any) => cb(settings);
    ipcRenderer.on("overlay:settings-changed", listener);
    return () => {
      ipcRenderer.removeListener("overlay:settings-changed", listener);
    };
  },
  onOverlayVisibility: (cb) => {
    const listener = (_event: unknown, visible: boolean) => cb(visible);
    ipcRenderer.on("overlay:visibility", listener);
    return () => {
      ipcRenderer.removeListener("overlay:visibility", listener);
    };
  },
  setOverlayAuthenticated: (authenticated) => {
    ipcRenderer.send("overlay:set-authenticated", authenticated);
  },
  discordUpdateState: (state) => {
    ipcRenderer.send("discord:update-state", state);
  },
  discordUpdateSettings: (settings) => {
    ipcRenderer.send("discord:update-settings", settings);
  },
  getDiscordStatus: () => ipcRenderer.invoke("discord:get-status"),
  discoverLanHosts: () => ipcRenderer.invoke("lan:discover-hosts"),
  startLanHost: (name, offer) => ipcRenderer.invoke("lan:start-host", name, offer),
  stopLanHost: () => ipcRenderer.invoke("lan:stop-host"),
  onLanAnswer: (cb) => {
    const listener = (_event: unknown, answer: string) => cb(answer);
    ipcRenderer.on("lan:answer", listener);
    return () => ipcRenderer.removeListener("lan:answer", listener);
  },
  mintPoToken: (identifier) => ipcRenderer.invoke("potoken:mint", identifier),
};

if (location.hostname === "www.youtube.com") {
  startPoTokenWorker();
} else {
  contextBridge.exposeInMainWorld("neritiumElectron", api);
}
