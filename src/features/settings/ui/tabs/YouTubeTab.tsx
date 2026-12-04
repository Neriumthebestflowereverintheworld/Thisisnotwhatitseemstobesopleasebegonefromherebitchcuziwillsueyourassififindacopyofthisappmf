import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "@/languages";
import { Button } from "@/shared/ui";
import type { ClientImportedPlaylist } from "@/features/library/services/import/importTypes";
import {
  connectGoogleAccount,
  disconnectGoogleAccount,
  ensureGoogleAccountLoaded,
  importGoogleAccountPlaylist,
  importGoogleLikedSongs,
  isGoogleAccountConnected,
  isGoogleAccountAvailable,
  listGooglePlaylists,
  type GoogleAccountPlaylist,
} from "@/features/library/services/import/sources/google/googleAccount";
import { useImportStore } from "@/features/library/store/importStore";
import { useModalStore } from "@/features/library/store/modalStore";
import { SettingBlock, SettingRow, SettingSection } from "../controls";

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

/**
 * Google / YouTube account connect. The OAuth PKCE handshake runs in the
 * Electron main process (`electron/google-oauth.ts`) and the renderer only ever
 * sees the scoped tokens, which stay in `sessionStorage` and are restored from
 * the main process's encrypted copy on the next launch. Playlists and liked
 * videos import through the regular client import pipeline, and playback
 * additionally uses the account for better availability on gated tracks.
 */
export function YouTubeTab({ searchQuery }: { searchQuery?: string }) {
  const { t } = useTranslation();

  const [connected, setConnected] = useState(isGoogleAccountConnected);
  const [connecting, setConnecting] = useState(false);
  const [playlists, setPlaylists] = useState<GoogleAccountPlaylist[]>([]);
  const [playlistsLoaded, setPlaylistsLoaded] = useState(false);
  const [loadingPlaylists, setLoadingPlaylists] = useState(false);
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPlaylists = useCallback(async () => {
    setLoadingPlaylists(true);
    setError(null);
    try {
      const list = await listGooglePlaylists();
      setPlaylists(list);
      setPlaylistsLoaded(true);
    } catch (err) {
      setError(errorMessage(err));
      if (!isGoogleAccountConnected()) setConnected(false);
    } finally {
      setLoadingPlaylists(false);
    }
  }, []);

  useEffect(() => {
    if (!connected) return;
    void loadPlaylists();
  }, [connected, loadPlaylists]);

  // The persisted session is restored asynchronously from the main process, so
  // the status above may flip after the first paint.
  useEffect(() => {
    let cancelled = false;
    void ensureGoogleAccountLoaded().then(() => {
      if (!cancelled) setConnected(isGoogleAccountConnected());
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleConnect = async () => {
    setConnecting(true);
    setError(null);
    try {
      await connectGoogleAccount();
      setConnected(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = () => {
    disconnectGoogleAccount();
    setConnected(false);
    setPlaylists([]);
    setPlaylistsLoaded(false);
    setError(null);
  };

  const startImport = async (
    key: string,
    load: () => Promise<ClientImportedPlaylist>,
  ) => {
    setImportingKey(key);
    setError(null);
    try {
      const playlist = await load();
      await useImportStore.getState().startAccountImport(playlist);
      // The import keeps running in the background (toast + review dialog);
      // close settings so the user lands on their library, not the menu.
      useModalStore.getState().closeSettings();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setImportingKey(null);
    }
  };

  const available = isGoogleAccountAvailable();
  const busy = connecting || importingKey !== null;

  return (
    <div className="flex flex-col gap-[18px]">
      {/* Connection status */}
      <div className="flex items-center justify-between px-[14px] py-[10px] rounded-lg bg-border-alpha-10">
        <div className="flex items-center gap-[10px]">
          <span
            className={`w-[8px] h-[8px] rounded-full shrink-0 ${
              connected
                ? "bg-[#ff0033] shadow-[0_0_8px_rgba(255,0,51,0.5)]"
                : "bg-text-tertiary/40"
            }`}
          />
          <span className="text-[13px] text-text-primary font-medium">
            {connected
              ? t("settings.youtube.status.connected") || "Connected to YouTube"
              : t("settings.youtube.status.disconnected") || "Not connected to YouTube"}
          </span>
        </div>
        <span className="text-[12px] text-text-tertiary font-mono">
          {connected
            ? t("settings.youtube.status.ready") || "Ready to import"
            : t("settings.youtube.status.waiting") || "Waiting for account"}
        </span>
      </div>

      {!available && (
        <div className="px-[14px] py-[10px] rounded-lg bg-border-alpha-10 text-[13px] text-text-secondary leading-[1.5]">
          {t("settings.youtube.desktop_only") ||
            "Connecting a Google account is only available in the desktop app."}
        </div>
      )}

      {/* Account */}
      <SettingSection label={t("settings.youtube.section_account") || "Account"}>
        <SettingRow
          title={t("settings.youtube.account.title") || "Google Account"}
          description={
            connected
              ? t("settings.youtube.account.connected_description") ||
                "Playback uses your account for better availability. Pick a playlist or your liked videos to import below."
              : t("settings.youtube.account.description") ||
                "Authorize Neritium to read your YouTube playlists and liked videos. Nothing on your account is changed."
          }
          titleKey="settings.youtube.account.title"
          descKey="settings.youtube.account.description"
          searchQuery={searchQuery}
          control={
            connected ? (
              <Button variant="outline" size="sm" onClick={handleDisconnect} disabled={busy}>
                {t("settings.youtube.disconnect") || "Disconnect"}
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                onClick={handleConnect}
                disabled={!available || busy}
              >
                {connecting
                  ? t("settings.youtube.connecting") || "Waiting for Google…"
                  : t("settings.youtube.connect") || "Connect Google"}
              </Button>
            )
          }
        />
      </SettingSection>

      {/* Import */}
      {connected && (
        <>
          <SettingSection label={t("settings.youtube.section_import") || "Import"}>
            <SettingRow
              title={t("settings.youtube.liked.title") || "Liked Videos"}
              description={
                t("settings.youtube.liked.description") ||
                "Import every video you have liked on YouTube into Neritium."
              }
              titleKey="settings.youtube.liked.title"
              descKey="settings.youtube.liked.description"
              searchQuery={searchQuery}
              control={
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void startImport("liked", () => importGoogleLikedSongs())
                  }
                >
                  {importingKey === "liked"
                    ? t("settings.youtube.playlists.importing") || "Importing…"
                    : t("settings.youtube.playlists.import") || "Import"}
                </Button>
              }
            />
          </SettingSection>

          <SettingSection>
            <SettingBlock
              title={t("settings.youtube.playlists.title") || "Your Playlists"}
              description={
                t("settings.youtube.playlists.description") ||
                "Import any playlist from your account, including private ones."
              }
              titleKey="settings.youtube.playlists.title"
              descKey="settings.youtube.playlists.description"
              searchQuery={searchQuery}
            >
              <div className="flex items-center justify-between gap-[12px]">
                <span className="text-[12px] text-text-tertiary">
                  {loadingPlaylists
                    ? t("settings.youtube.playlists.loading") || "Loading your playlists…"
                    : t("settings.youtube.playlists.count", {
                        count: playlists.length,
                      }) ||
                      `${playlists.length} playlists`}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={loadingPlaylists || busy}
                  onClick={() => void loadPlaylists()}
                >
                  {t("settings.youtube.playlists.refresh") || "Refresh"}
                </Button>
              </div>

              {playlistsLoaded && playlists.length === 0 ? (
                <p className="text-[12.5px] text-text-tertiary m-0">
                  {t("settings.youtube.playlists.empty") ||
                    "No playlists were found on this account."}
                </p>
              ) : (
                <div className="max-h-[280px] overflow-y-auto rounded-lg bg-border-alpha-10 divide-y divide-solid divide-border-primary">
                  {playlists.map((playlist) => (
                    <div
                      key={playlist.id}
                      className="flex items-center gap-[12px] px-[14px] py-[10px]"
                    >
                      <div className="flex-1 min-w-0 flex flex-col gap-[2px]">
                        <span className="text-[13px] text-text-primary font-medium truncate">
                          {playlist.name}
                        </span>
                        <span className="text-[12px] text-text-tertiary truncate">
                          {t("settings.youtube.playlists.track_count", {
                            count: playlist.trackCount,
                          }) || `${playlist.trackCount} songs`}
                        </span>
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy || playlist.trackCount === 0}
                        onClick={() =>
                          void startImport(playlist.id, () =>
                            importGoogleAccountPlaylist(playlist.id, playlist.name),
                          )
                        }
                      >
                        {importingKey === playlist.id
                          ? t("settings.youtube.playlists.importing") || "Importing…"
                          : t("settings.youtube.playlists.import") || "Import"}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </SettingBlock>
          </SettingSection>
        </>
      )}

      {error && (
        <div className="px-[14px] py-[8px] rounded-lg bg-red-500/10 text-[12px] text-red-400 break-words">
          {t("settings.youtube.error_prefix") || "Error"}: {error}
        </div>
      )}
    </div>
  );
}
