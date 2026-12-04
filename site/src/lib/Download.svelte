<script>
  import { onMount } from "svelte";
  import { version } from "./data.js";
  import {
    downloadTargets,
    latestReleaseUrl,
    loadLatestRelease,
    releasesUrl,
  } from "./releases.js";

  // The manifest is the only source of download URLs: the site links straight
  // at the public release assets, so nothing is hosted or proxied here.
  let release = $state(null);
  let manifestState = $state("loading");

  onMount(() => {
    const controller = new AbortController();
    loadLatestRelease(controller.signal).then((result) => {
      if (result) {
        release = result;
        manifestState = "ready";
      } else if (!controller.signal.aborted) {
        manifestState = "unavailable";
      }
    });
    return () => controller.abort();
  });

  const currentVersion = $derived(release?.version ?? version);
  const primaryHref = $derived(release?.assets?.["windows-x64"]?.url ?? latestReleaseUrl);
  const rows = $derived(
    downloadTargets.flatMap((target) => {
      const asset = release?.assets?.[target.key];
      // An Intel macOS build is optional; do not advertise what is not published.
      if (target.key === "macos-x64" && !asset) return [];
      return [{ ...target, href: asset?.url ?? latestReleaseUrl, published: Boolean(asset) }];
    }),
  );

  const iosHref = $derived(
    rows.find((row) => row.key === "ios")?.href ?? latestReleaseUrl,
  );
  let iosDialogOpen = $state(false);
  let iosButton = $state(null);
  let iosDialog = $state(null);
  let iosDialogWasOpen = false;

  // A modal has to take focus while it is open and hand it back to the row it
  // came from, otherwise keyboard and screen-reader users stay on the page
  // behind it and Cancel leaves focus on <body>.
  $effect(() => {
    if (iosDialogOpen) {
      iosDialog?.focus();
      iosDialogWasOpen = true;
    } else if (iosDialogWasOpen) {
      iosButton?.focus();
      iosDialogWasOpen = false;
    }
  });
</script>

<svelte:window
  onkeydown={(event) => {
    if (!iosDialogOpen) return;
    if (event.key === "Escape") {
      iosDialogOpen = false;
      return;
    }
    if (event.key !== "Tab") return;
    // Keep Tab inside the modal; without this it walks into the page behind it.
    const focusables = iosDialog?.querySelectorAll("a[href], button");
    if (!focusables?.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey) {
      if (document.activeElement === first || document.activeElement === iosDialog) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }}
/>

<section id="download" class="mx-auto w-[min(1120px,100%-48px)] pb-16 lg:pb-24 max-[640px]:w-[calc(100%-32px)]">
  <div
    class="reveal grid items-center gap-10 rounded-panel px-8 py-12 lg:grid-cols-[5fr_4fr] lg:gap-14 lg:px-16 lg:py-20"
    style="background: linear-gradient(120deg, rgba(213, 101, 40, 0.18), rgba(225, 157, 130, 0.07) 55%, transparent); border: 1px solid var(--color-panel);"
  >
    <div>
      <p class="font-mono text-meta text-signal-hot">download</p>
      <h2 class="mt-4 text-display font-semibold text-ink">
        Neritium <span class="font-mono">v{currentVersion}</span><br />is ready.
      </h2>
      <p class="mt-6 max-w-[46ch] text-lede text-ink-soft">
        Every release is built for the five platforms and published as GitHub
        Releases assets. Downloads come straight from that release, with the
        SHA-256 checksum listed for each file.
      </p>
      <div class="mt-8 flex flex-wrap items-center gap-4">
        <a
          href={primaryHref}
          class="inline-flex h-14 items-center rounded-control bg-signal-hot px-7 text-lede font-semibold text-canvas transition-[filter] duration-150 ease-sleeve hover:brightness-110"
        >
          Download v{currentVersion}
        </a>
        <a
          href={releasesUrl}
          class="inline-flex h-14 items-center rounded-control border border-line bg-surface px-7 text-lede font-medium text-ink transition-colors duration-150 ease-sleeve hover:border-signal"
        >
          See all releases
        </a>
      </div>
      {#if manifestState === "unavailable"}
        <p class="mt-4 font-mono text-meta text-ink-soft">
          live manifest unavailable — links open the latest release page
        </p>
      {/if}
    </div>

    <ul class="m-0 grid gap-2.5 p-0" aria-label="Builds per platform">
      {#each rows as row (row.key)}
        <li>
          {#if row.key === "ios"}
            <button
              type="button"
              bind:this={iosButton}
              onclick={() => (iosDialogOpen = true)}
              class="flex w-full cursor-pointer items-baseline justify-between gap-3 rounded-control border border-line bg-surface/80 px-5 py-4 text-left font-mono text-meta transition-colors duration-150 ease-sleeve hover:border-signal"
            >
              <span class="font-medium text-ink">{row.name}</span>
              <span class="text-ink-soft">{row.format}</span>
            </button>
          {:else}
            <a
              href={row.href}
              class="flex items-baseline justify-between gap-3 rounded-control border border-line bg-surface/80 px-5 py-4 font-mono text-meta transition-colors duration-150 ease-sleeve hover:border-signal"
            >
              <span class="font-medium text-ink">{row.name}</span>
              <span class="text-ink-soft">{row.format}</span>
            </a>
          {/if}
        </li>
      {/each}
    </ul>
  </div>

  {#if iosDialogOpen}
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-6 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ios-sideload-title"
        tabindex="-1"
        bind:this={iosDialog}
        class="w-[min(520px,100%)] rounded-panel border border-line bg-surface p-7 shadow-2xl focus:outline-none"
      >
        <p class="font-mono text-meta text-signal-hot">ios · unsigned ipa</p>
        <h3 id="ios-sideload-title" class="mt-3 text-title font-semibold text-ink">
          The iOS build needs sideloading.
        </h3>
        <p class="mt-4 text-body text-ink-soft">
          This <code class="font-mono text-ink">.ipa</code> is unsigned, so iOS will not
          open it on its own. Sideload it with AltStore, Sideloadly or Apple
          Configurator, signing it with your own Apple ID. You need one of those
          tools before the file is useful.
        </p>
        <div class="mt-6 flex flex-wrap items-center gap-3">
          <a
            href={iosHref}
            target="_blank"
            rel="noreferrer"
            onclick={() => (iosDialogOpen = false)}
            class="inline-flex h-11 items-center rounded-control bg-signal-hot px-5 text-body font-semibold text-canvas transition-[filter] duration-150 ease-sleeve hover:brightness-110"
          >
            Download the .ipa
          </a>
          <button
            type="button"
            onclick={() => (iosDialogOpen = false)}
            class="inline-flex h-11 cursor-pointer items-center rounded-control border border-line bg-surface px-5 text-body font-medium text-ink transition-colors duration-150 ease-sleeve hover:border-signal"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  {/if}
</section>
