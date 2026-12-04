import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { fileURLToPath } from "node:url";

// The site reads real data (version, build targets) from the app's own
// package.json, so the dev server must be allowed to read one level up.
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  plugins: [
    tailwindcss(),
    svelte(),
    // Inline JS/CSS only; leave screenshots as files (recommended-config
    // override is off so the assetsInlineLimit below is respected).
    viteSingleFile({ useRecommendedBuildConfig: false }),
  ],
  server: {
    fs: { allow: [repoRoot] },
  },
  build: {
    // JS and CSS are inlined into a single index.html (vite-plugin-singlefile);
    // screenshots stay as files so the page itself stays small and cacheable.
    assetsInlineLimit: 4096,
    cssCodeSplit: false,
  },
});
