<script>
  import lyricsShot from "../assets/lyrics_preview.webp";
</script>

<section id="lyrics" class="relative overflow-hidden border-y border-line bg-surface">
  <div class="mx-auto w-[min(1120px,100%-48px)] section-pad max-[640px]:w-[calc(100%-32px)]">
    <div class="grid items-center gap-12 lg:grid-cols-[4fr_5fr] lg:gap-16">
      <div class="reveal">
        <p class="font-mono text-meta text-signal-hot">lyrics</p>
        <h2 class="mt-4 text-display font-semibold text-ink">
          Read the song<br />as it plays.
        </h2>
        <p class="mt-6 max-w-[44ch] text-lede text-ink-soft">
          Every word lights up at the moment it is sung, and the player drops to
          syllable timing whenever the lyric source provides it. The same engine
          drives the reactive visuals, so the screen always matches what you
          hear. A per-track offset keeps even the odd one in time.
        </p>
        <p class="mt-6 font-mono text-meta text-ink-soft">
          sync: word_level / syllable_level · per-track offset
        </p>
      </div>

      <figure class="reveal glow-float overflow-hidden rounded-panel border border-line">
        <img
          src={lyricsShot}
          alt="Neritium fullscreen mode with large lyrics while the track plays"
          width="1600"
          height="1009"
          loading="lazy"
        />
      </figure>
    </div>
  </div>
</section>
