<script>
  import Spine from "./lib/Spine.svelte";
  import Header from "./lib/Header.svelte";
  import Hero from "./lib/Hero.svelte";
  import Lyrics from "./lib/Lyrics.svelte";
  import Features from "./lib/Features.svelte";
  import Download from "./lib/Download.svelte";
  import Questions from "./lib/Questions.svelte";
  import Footer from "./lib/Footer.svelte";
  import ShareRoute from "./lib/ShareRoute.svelte";
  import { onMount } from "svelte";

  // Share links minted by the app land on /<type>?id=<id> (or /<type>/<id>);
  // validation mirrors electron/deeplink.ts so junk URLs fall back to the
  // normal marketing page instead of a broken card.
  const SHARE_PATTERNS = {
    track: /^[A-Za-z0-9_-]{11}$/,
    artist: /^UC[A-Za-z0-9_-]{22}$/,
    album: /^MPRE[A-Za-z0-9_-]{4,64}$/,
    playlist: /^[^\x00-\x1f]{1,200}$/,
  };

  function parseShareRoute() {
    const segments = window.location.pathname.split("/").filter(Boolean);
    const type = (segments.shift() || "").toLowerCase();
    const pattern = SHARE_PATTERNS[type];
    if (!pattern) return null;
    const params = new URLSearchParams(window.location.search);
    const ids = params.getAll("id");
    if (ids.length > 1) return null;
    let id = ids[0] ?? segments.shift();
    if (!id || segments.length > 0) return null;
    if (!pattern.test(id)) return null;
    return { type, id };
  }

  const shareRoute = parseShareRoute();

  // The sleeve edge encodes state: idle, playing, paused.
  let edgeState = $state("idle");

  onMount(() => {
    // MOTION 2: one-shot lift reveals as sections come into view.
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const items = document.querySelectorAll(".reveal");
    if (reduced || !("IntersectionObserver" in window)) {
      items.forEach((el) => el.classList.add("shown"));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("shown");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.16 },
    );
    items.forEach((el) => observer.observe(el));
  });
</script>

{#if shareRoute}
  <ShareRoute type={shareRoute.type} id={shareRoute.id} />
{:else}
  <Spine state={edgeState} />
  <Header />

  <main class="lg:pl-16">
    <Hero onStateChange={(s) => (edgeState = s)} />
    <Lyrics />
    <Features />
    <Download />
    <Questions />
    <Footer />
  </main>
{/if}
