<script>
  // Share-link landing for neritium.xyz/<type>?id=<id>: bounces people into
  // the app through the neritium:// protocol, with a download fallback for
  // anyone who doesn't have it installed yet.
  import { onMount } from "svelte";
  import { latestReleaseUrl, version } from "./data.js";
  import icon from "../assets/icon.png";

  let { type, id } = $props();

  const entityNames = {
    track: "Track",
    artist: "Artist",
    album: "Album",
    playlist: "Playlist",
  };

  const deepLink = `neritium://${type}?id=${encodeURIComponent(id)}`;
  let autoTried = $state(false);

  onMount(() => {
    // one silent attempt through a detached iframe so browsers without the
    // protocol registered stay on this page instead of erroring out
    const timer = setTimeout(() => {
      if (autoTried) return;
      autoTried = true;
      const frame = document.createElement("iframe");
      frame.style.display = "none";
      frame.src = deepLink;
      document.body.appendChild(frame);
      setTimeout(() => frame.remove(), 3000);
    }, 700);
    return () => clearTimeout(timer);
  });
</script>

<main class="flex min-h-dvh items-center justify-center px-6">
  <section class="w-full max-w-[460px] rounded-panel border border-line bg-elevated/70 p-8 text-center shadow-xl">
    <img src={icon} alt="" width="56" height="56" class="mx-auto rounded-control" />
    <h1 class="mt-5 text-display font-semibold tracking-tight text-ink">
      {entityNames[type] ?? "Link"} on Neritium
    </h1>
    <p class="mx-auto mt-3 max-w-[340px] text-meta text-ink-soft">
      This {entityNames[type]?.toLowerCase() ?? "link"} opens in Neritium, a
      desktop music player with syllable-synced lyrics.
    </p>
    <div class="mt-7 flex flex-col items-center gap-3">
      <a
        href={deepLink}
        class="inline-flex h-12 w-full items-center justify-center rounded-control bg-signal-hot px-6 text-meta font-semibold text-canvas transition-[filter] duration-150 ease-sleeve hover:brightness-110"
      >
        Open in Neritium
      </a>
      <a
        href={latestReleaseUrl}
        class="inline-flex h-12 w-full items-center justify-center rounded-control border border-line px-6 text-meta font-medium text-ink-soft transition-colors duration-150 ease-sleeve hover:text-ink"
      >
        Don't have it? Get Neritium v{version}
      </a>
    </div>
  </section>
</main>
