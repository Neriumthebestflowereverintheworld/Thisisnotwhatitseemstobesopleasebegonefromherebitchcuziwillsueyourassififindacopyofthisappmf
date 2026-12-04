/**
 * Bundles the four workers (TypeScript) into plain ESM the VPS server can
 * import, and the voice host into a single file that loads discord.js and the
 * native crypto libs from voice-host/node_modules.
 *
 * Run once per deploy: `npm run build` inside backend/.
 */

import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

const common = {
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  packages: "external",
  sourcemap: false,
  minify: false,
  logLevel: "info",
};

// The workers import only each other — no runtime dependencies to keep external.
await build({
  ...common,
  entryPoints: [
    path.join(here, "entries/api.ts"),
    path.join(here, "entries/party.ts"),
    path.join(here, "entries/playlists.ts"),
    path.join(here, "entries/bot.ts"),
  ],
  outdir: path.join(here, "dist"),
  entryNames: "[name]",
  
});

// The voice host keeps discord.js / @discordjs/voice / sodium-native external;
// they resolve from discord-bot/voice-host/node_modules at runtime, so that
// directory must be installed on the VPS (pnpm install there).
await build({
  ...common,
  entryPoints: [path.join(here, "..", "discord-bot/voice-host/src/main.ts")],
  outfile: path.join(here, "..", "discord-bot/voice-host/dist/voice-host.js"),
  
});

console.log("build: done");
