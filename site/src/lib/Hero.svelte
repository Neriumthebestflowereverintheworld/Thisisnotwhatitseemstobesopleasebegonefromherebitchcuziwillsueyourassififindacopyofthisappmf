<script>
  import homeShot from "../assets/home.png";
  import { latestReleaseUrl, platforms, releaseUrl, version } from "./data.js";

  let { onStateChange } = $props();

  const words = [
    { text: "we", join: false },
    { text: "were", join: false },
    { text: "danc", join: false },
    { text: "ing", join: true },
    { text: "in", join: false },
    { text: "the", join: false },
    { text: "dark", join: false },
  ];
  let litUntil = $state(-1);
  let timers = [];

  function run() {
    timers.forEach(clearTimeout);
    timers = [];
    litUntil = -1;
    onStateChange("playing");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      litUntil = words.length - 1;
      onStateChange("paused");
      return;
    }
    words.forEach((_, index) => {
      timers.push(
        setTimeout(() => {
          litUntil = index;
          if (index === words.length - 1) {
            onStateChange("paused");
          }
        }, 130 + index * 260),
      );
    });
  }

  $effect(() => {
    // One automatic pass when the hero loads; afterwards it is click-driven.
    const t = setTimeout(run, 700);
    return () => {
      clearTimeout(t);
      timers.forEach(clearTimeout);
    };
  });
</script>

<section id="top" class="relative overflow-hidden">
  <!-- one warm glow behind the hero art (the floating layer's light) -->
  <div
    class="pointer-events-none absolute right-[-12%] top-[-20%] h-[560px] w-[560px] rounded-full opacity-40"
    style="background: radial-gradient(closest-side, rgba(225, 157, 130, 0.3), transparent 70%);"
    aria-hidden="true"
  ></div>

  <div class="relative mx-auto w-[min(1120px,100%-48px)] section-pad max-[640px]:w-[calc(100%-32px)]">
    <div class="grid items-center gap-12 lg:grid-cols-[5fr_4fr] lg:gap-16">
      <div>
        <p class="font-mono text-meta text-ink-soft">
          v{version} · windows macos linux android ios
        </p>
        <h1 class="mt-5 text-hero font-bold text-ink">
          Every word<br /><span class="text-gradient">lands on time.</span>
        </h1>
        <p class="mt-7 max-w-[46ch] text-lede text-ink-soft">
          Neritium is the music player for a library you own. Lyrics light up as
          they are sung, crossfade keeps the night going with the screen off,
          and everything you import stays yours. Free for personal use.
        </p>

        <div class="mt-9 flex flex-wrap items-center gap-4">
          <a
            href={latestReleaseUrl}
            class="inline-flex h-14 items-center rounded-control bg-signal-hot px-7 text-lede font-semibold text-canvas transition-[filter] duration-150 ease-sleeve hover:brightness-110"
          >
            Download v{version}
          </a>
          <a
            href={releaseUrl}
            class="inline-flex h-14 items-center rounded-control border border-line bg-surface px-7 text-lede font-medium text-ink transition-colors duration-150 ease-sleeve hover:border-signal"
          >
            All releases
          </a>
        </div>

        <ul class="mt-9 flex flex-wrap gap-x-6 gap-y-1.5 font-mono text-meta text-ink-soft" aria-label="Available platforms">
          {#each platforms as name}
            <li>{name}</li>
          {/each}
        </ul>
      </div>

      <div class="relative">
        <figure class="overflow-hidden rounded-panel border border-line">
          <img
            src={homeShot}
            alt="The Neritium home screen: album artwork, the library and the player bar"
            width="1200"
            height="780"
            fetchpriority="high"
          />
        </figure>

        <!-- the floating now-playing layer: karaoke demo, sleeve edge on top -->
        <div
          class="glow-float absolute bottom-[-34px] left-0 w-[min(340px,88%)] rounded-card border border-line bg-elevated lg:left-[-22px]"
        >
          <div class="sleeve-edge h-[3px] w-full rounded-t-card" data-state={litUntil < 0 ? "idle" : litUntil >= words.length - 1 ? "paused" : "playing"}></div>
          <div class="px-5 py-4">
            <p class="font-mono text-meta text-ink-soft">now playing · lyrics</p>
            <p class="mt-2.5 text-title font-semibold leading-snug" aria-label="Lyric demo: we were dancing in the dark">
              {#each words as word, index}
                <span
                  class="transition-colors duration-150 ease-sleeve"
                  class:text-ink={index <= litUntil}
                  class:text-signal-hot={index === litUntil}
                  class:text-ink-soft={index > litUntil}
                >{index > 0 && !word.join ? " " : ""}{word.text}</span>
              {/each}
            </p>
            <button
              type="button"
              class="mt-3.5 h-11 rounded-control border border-line px-4 text-meta font-medium text-ink transition-colors duration-150 ease-sleeve hover:border-signal"
              onclick={run}
            >
              Play the line
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</section>
