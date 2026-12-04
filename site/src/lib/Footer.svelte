<script>
  import icon from "../assets/icon.png";
  import {
    contactEmail,
    licenseUrl,
    privacyUrl,
    repoUrl,
    termsUrl,
    version,
  } from "./data.js";

  const links = [
    { label: "github", href: repoUrl },
    { label: "license", href: licenseUrl },
    { label: "privacy", href: privacyUrl },
    { label: "terms", href: termsUrl },
  ];
</script>

<footer class="border-t border-line bg-surface">
  <div class="mx-auto w-[min(1120px,100%-48px)] py-12 max-[640px]:w-[calc(100%-32px)]">
    <div class="flex flex-wrap items-center gap-x-8 gap-y-4">
      <a href="#top" class="flex items-center gap-2.5 text-title font-semibold">
        <img src={icon} alt="" width="28" height="28" class="rounded-control" />
        Neritium
      </a>
      <nav class="flex flex-wrap gap-x-6 gap-y-2 font-mono text-meta text-ink-soft" aria-label="Project links">
        {#each links as link (link.label)}
          <a href={link.href} class="underline hover:text-ink">{link.label}</a>
        {/each}
        <a href="mailto:{contactEmail}" class="underline hover:text-ink">{contactEmail}</a>
      </nav>
    </div>

    <p class="mt-6 max-w-[72ch] font-mono text-meta text-ink-soft">
      v{version} · maintained by the neritium project contributors and
      feralbureau. not affiliated with google, youtube, spotify, last.fm or
      discord.
    </p>
  </div>
</footer>
