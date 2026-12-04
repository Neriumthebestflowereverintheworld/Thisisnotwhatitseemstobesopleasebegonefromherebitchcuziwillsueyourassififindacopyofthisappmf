import { useCallback, useEffect } from "react";
import {
  LuRadio,
  LuStepForward,
  LuListPlus,
  LuHeart,
  LuPlus,
  LuTrash2,
  LuFolderPlus,
  LuLayers,
} from "react-icons/lu";
import type { DropdownMenuItem } from "@/shared/ui/DropdownMenu";
import { playerEngine } from "../engine/playerEngine";
import {
  usePlaylistsList,
  useLikeTrack,
  useUnlikeTrack,
  useIsTrackLiked,
  useModalStore,
} from "@/features/library";
import { isArtistMixId } from "@/features/library/services/artistMix";
import type { Track } from "@/shared/types";
import { useTranslation } from "@/languages";
import { showToast } from "@/shared/ui";
import { useStemsPanelStore } from "@/features/stems/store";

export interface SongMenuContext {
  id?: string;
  title: string;
  artists: string;
  coverUrl: string;
  duration?: string;
  durationMs?: number;
  searchType?: "track" | "album" | "artist" | "playlist";
  totalTracks?: number;
  playlistId?: string;
  playlistItemId?: string;
  playlistTitle?: string;
  /** Kept on queue/radio actions so an addon result still resolves as addon. */
  addon?: Track["addon"];
}

export function useSongMenuItems(ctx: SongMenuContext): DropdownMenuItem[] {
  const { t } = useTranslation();
  const {
    id,
    title,
    artists,
    coverUrl,
    duration,
    durationMs,
    searchType,
    totalTracks,
    playlistId,
    playlistItemId,
    playlistTitle,
    addon,
  } = ctx;

  const { data: playlistsData } = usePlaylistsList();

  const likeMutation = useLikeTrack();
  const unlikeMutation = useUnlikeTrack();

  const liked = useIsTrackLiked(id);
  const stemsAvailable = useStemsPanelStore((state) => state.available);

  // Desktop separates through the main process; everywhere else the backend
  // capability decides whether the menu item is real or a dead button.
  useEffect(() => {
    if (id && !window.neritiumElectron?.stemsSeparate) {
      void useStemsPanelStore.getState().probe();
    }
  }, [id]);

  const handleLike = useCallback(async () => {
    if (!id) return;
    if (liked) {
      unlikeMutation.mutate(id);
    } else {
      likeMutation.mutate(id);
    }
  }, [id, liked, likeMutation, unlikeMutation]);

  const buildMenu = useCallback((): DropdownMenuItem[] => {
    const isTrack = searchType === "track" || !searchType;
    const queueTrack = (): Track => ({
      id: id!,
      title,
      artists,
      coverUrl,
      durationMs: durationMs ?? 0,
      playCount: 0,
      ...(addon ? { addon } : {}),
    });
    const isAddon = Boolean(addon);

    if (isTrack) {
      if (playlistId) {
        return [
          {
            id: "start-radio",
            label: t("common.start_radio"),
            icon: <LuRadio size={15} />,
            onClick: () => {
              if (!id) return;
              void playerEngine.startRadioStation(queueTrack());
            },
          },
          {
            id: "play-next",
            label: t("common.play_next"),
            icon: <LuStepForward size={15} />,
            onClick: () => {
              if (!id) return;
              playerEngine.playNext(queueTrack());
            },
          },
          {
            id: "add-to-queue",
            label: t("common.add_to_queue"),
            icon: <LuListPlus size={15} />,
            onClick: () => {
              if (!id) return;
              playerEngine.addToQueue(queueTrack());
              showToast(t("common.added_to_queue"), "checkmark", {
                description: artists ? `${title} - ${artists}` : title,
              });
            },
          },
          {
            id: "add-to-playlist",
            label: t("common.add_to_playlist"),
            icon: <LuPlus size={15} />,
            onClick: () => {
              if (!id) return;
              // The playlist being viewed is already a target, so it stays out
              // of the list instead of failing with a duplicate-track error.
              useModalStore.getState().openAddToPlaylist({
                id,
                title,
                artists,
                coverUrl,
                duration,
                playlists: (playlistsData?.playlists ?? []).filter(
                  (playlist) => playlist.id !== playlistId,
                ),
              });
            },
          },
          {
            id: liked ? "unlike-track" : "like-track",
            label: liked ? t("common.unlike") : t("common.like"),
            icon: (
              <LuHeart
                size={15}
                className={liked ? "fill-red-500 text-red-500" : "text-text-secondary"}
              />
            ),
            onClick: handleLike,
          },
          // The artist mix has no stored items: removing a track from it would
          // mean unsaving the artist, so the action is not offered there.
          ...(isArtistMixId(playlistId)
            ? []
            : [
                {
                  id: "remove-from-playlist",
                  label: t("common.remove_from_playlist"),
                  icon: <LuTrash2 size={15} />,
                  danger: true,
                  onClick: () => {
                    if (!id) return;
                    useModalStore.getState().openRemoveFromPlaylist({
                      trackId: id,
                      playlistItemId,
                      trackTitle: title,
                      trackArtists: artists,
                      trackCoverUrl: coverUrl,
                      playlistId,
                      playlistTitle,
                    });
                  },
                },
              ]),
        ];
      }

      return [
        // Offered wherever separation is real: the Electron main process, or a
        // deployment whose backend has a Demucs service configured.
        ...(id && !isAddon && (window.neritiumElectron?.stemsSeparate || stemsAvailable === true)
          ? [
              {
                id: "separate-stems",
                label: "Separate stems (DJ)",
                icon: <LuLayers size={15} />,
                onClick: () => {
                  useStemsPanelStore.getState().open({
                    id: id!,
                    title,
                    artists,
                    coverUrl,
                    durationMs: durationMs ?? 0,
                    playCount: 0,
                  });
                },
              },
            ]
          : []),
        ...(isAddon
          ? []
          : [
              {
                id: "start-radio",
                label: t("common.start_radio"),
                icon: <LuRadio size={15} />,
                onClick: () => {
                  if (!id) return;
                  void playerEngine.startRadioStation(queueTrack());
                },
              },
            ]),
        {
          id: "play-next",
          label: t("common.play_next"),
          icon: <LuStepForward size={15} />,
          onClick: () => {
            if (!id) return;
            playerEngine.playNext(queueTrack());
          },
        },
        {
          id: "add-to-queue",
          label: t("common.add_to_queue"),
          icon: <LuListPlus size={15} />,
          onClick: () => {
            if (!id) return;
            playerEngine.addToQueue(queueTrack());
            showToast(t("common.added_to_queue"), "checkmark", {
              description: artists ? `${title} - ${artists}` : title,
            });
          },
        },
        // Library actions need a native catalog id; an addon-only result has none.
        ...(isAddon
          ? []
          : [
              {
                id: liked ? "unlike-track" : "like-track",
                label: liked ? t("common.unlike") : t("common.like"),
                icon: (
                  <LuHeart
                    size={15}
                    className={liked ? "fill-red-500 text-red-500" : "text-text-secondary"}
                  />
                ),
                onClick: handleLike,
              },
              {
                id: "add-to-playlist",
                label: t("common.add_to_playlist"),
                icon: <LuPlus size={15} />,
                onClick: () => {
                  if (!id) return;
                  useModalStore.getState().openAddToPlaylist({
                    id,
                    title,
                    artists,
                    coverUrl,
                    duration,
                    playlists: playlistsData?.playlists ?? [],
                  });
                },
              },
            ]),
      ];
    }

    return [
      {
        id: "add-to-library",
        label: t("common.add_to_library"),
        icon: <LuFolderPlus size={15} />,
        onClick: () => {
          if (!id) return;
          useModalStore.getState().openAddToLibrary({
            id,
            title,
            coverUrl,
            type: (searchType as "album" | "artist" | "playlist") || "album",
            subtitle: artists,
            totalTracks,
          });
        },
      },
    ];
  }, [
    id,
    title,
    artists,
    coverUrl,
    duration,
    durationMs,
    searchType,
    totalTracks,
    playlistId,
    playlistItemId,
    playlistTitle,
    addon,
    liked,
    handleLike,
    playlistsData,
    t,
  ]);

  return buildMenu();
}
