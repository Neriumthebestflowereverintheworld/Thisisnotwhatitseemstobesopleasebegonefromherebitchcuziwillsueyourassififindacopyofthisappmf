<script>
  import icon from "../assets/icon.png";
  import { latestReleaseUrl, version } from "./data.js";

  let menuOpen = $state(false);

  const links = [
    { href: "#lyrics", label: "Lyrics" },
    { href: "#features", label: "Features" },
    { href: "#download", label: "Download" },
    { href: "#questions", label: "Questions" },
  ];

  function closeMenu() {
    menuOpen = false;
  }

  function onKeydown(event) {
    if (event.key === "Escape" && menuOpen) {
      menuOpen = false;
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<header class="sticky top-0 z-30 border-b border-line bg-canvas/88 backdrop-blur-md">
  <div class="mx-auto flex w-[min(1120px,100%-48px)] items-center gap-4 py-3.5 max-[640px]:w-[calc(100%-32px)]">
    <a href="#top" class="flex items-center gap-2.5 text-title font-semibold tracking-tight">
      <img src={icon} alt="" width="30" height="30" class="rounded-control" />
      Neritium
    </a>

    <nav class="ml-auto hidden items-center gap-1 lg:flex" aria-label="Sections">
      {#each links as link}
        <a
          href={link.href}
          class="rounded-control px-3.5 py-2 text-meta font-medium text-ink-soft transition-colors duration-150 ease-sleeve hover:text-ink"
        >
          {link.label}
        </a>
      {/each}
    </nav>

    <a
      href={latestReleaseUrl}
      class="ml-3 hidden h-11 items-center rounded-control bg-signal-hot px-5 text-meta font-semibold text-canvas transition-[filter] duration-150 ease-sleeve hover:brightness-110 lg:inline-flex"
    >
      Download v{version}
    </a>

    <button
      type="button"
      class="ml-auto flex h-11 w-11 items-center justify-center rounded-control border border-line bg-surface lg:hidden"
      aria-label={menuOpen ? "Close menu" : "Open menu"}
      aria-expanded={menuOpen}
      aria-controls="mobile-nav"
      onclick={() => (menuOpen = !menuOpen)}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
        <path d="M4 7h16M4 12h16M4 17h16"></path>
      </svg>
    </button>
  </div>

  {#if menuOpen}
    <nav id="mobile-nav" class="border-t border-line lg:hidden" aria-label="Sections">
      <div class="mx-auto flex w-[min(1120px,100%-48px)] flex-col max-[640px]:w-[calc(100%-32px)]">
        {#each links as link}
          <a
            href={link.href}
            class="flex min-h-12 items-center border-b border-line text-body font-medium"
            onclick={closeMenu}
          >
            {link.label}
          </a>
        {/each}
        <a
          href={latestReleaseUrl}
          class="my-4 flex h-12 items-center justify-center rounded-control bg-signal-hot text-body font-semibold text-canvas transition-[filter] duration-150 hover:brightness-110"
          onclick={closeMenu}
        >
          Download v{version}
        </a>
      </div>
    </nav>
  {/if}
</header>
