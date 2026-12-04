<script>
  import { questions } from "./data.js";
</script>

<section id="questions" class="mx-auto w-[min(1120px,100%-48px)] pb-16 lg:pb-24 max-[640px]:w-[calc(100%-32px)]">
  <div class="grid gap-8 lg:grid-cols-[4fr_8fr] lg:gap-12">
    <div class="reveal">
      <p class="font-mono text-meta text-signal-hot">questions</p>
      <h2 class="mt-4 text-display font-semibold text-ink">The short answers.</h2>
    </div>

    <div class="reveal">
      {#each questions as item (item.q)}
        <details class="group border-t border-line last:border-b">
          <summary
            class="flex min-h-14 list-none items-baseline justify-between gap-4 py-5 text-title font-semibold text-ink [&::-webkit-details-marker]:hidden"
          >
            {item.q}
            <span
              class="font-mono text-title leading-none text-signal-hot transition-transform duration-150 ease-sleeve group-open:rotate-45"
              aria-hidden="true"
            >+</span>
          </summary>
          <p class="max-w-[62ch] pb-6 text-body text-ink-soft">
            {item.a}
            {#if item.link}
              {" "}<a href={item.link.href} class="font-medium text-ink underline">{item.link.label}</a>
            {/if}
          </p>
        </details>
      {/each}
    </div>
  </div>
</section>
