<script>
  import { features } from "./data.js";
</script>

<section id="features" class="mx-auto w-[min(1120px,100%-48px)] section-pad max-[640px]:w-[calc(100%-32px)]">
  <div class="reveal max-w-[36ch]">
    <p class="font-mono text-meta text-signal-hot">features</p>
    <h2 class="mt-4 text-display font-semibold text-ink">
      Made for sessions that run long.
    </h2>
  </div>

  <!-- the printed tracklist: catalogue numbers in mono, hairline rules -->
  <dl class="mt-14">
    {#each features as feature (feature.n)}
      <div
        class="group grid gap-3 border-t border-line py-8 transition-colors duration-150 ease-sleeve hover:bg-surface lg:grid-cols-[5fr_7fr] lg:gap-10"
      >
        <dt class="flex items-baseline gap-5">
          <span class="font-mono text-meta text-ink-soft transition-colors duration-150 ease-sleeve group-hover:text-signal-hot"
            >{feature.n}</span
          >
          <span class="text-title font-semibold text-ink">{feature.title}</span>
        </dt>
        <dd class="m-0">
          <p class="max-w-[58ch] text-body text-ink-soft">{feature.body}</p>
          <span class="mt-2 block font-mono text-meta text-ink-soft">{feature.meta}</span>
        </dd>
      </div>
    {/each}
    <div class="border-t border-line"></div>
  </dl>
</section>
