// Fills the Google OAuth constants in src/shared/config/oauthClients.ts from
// the build environment (GitHub Actions secrets for releases). GitHub push
// protection keeps OAuth credentials out of the public repo, so release builds
// bake them in here — afterwards the values live only in the artifacts.
//
// Usage: GOOGLE_OAUTH_CLIENT_ID=… GOOGLE_OAUTH_CLIENT_SECRET=… node scripts/inject-oauth-env.mjs
// Without the env vars the file is left untouched (local dev reads .env).

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const target = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "shared",
  "config",
  "oauthClients.ts",
);

const replacements = [
  ["BAKED_GOOGLE_OAUTH_CLIENT_ID", process.env.GOOGLE_OAUTH_CLIENT_ID?.trim()],
  ["BAKED_GOOGLE_OAUTH_CLIENT_SECRET", process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim()],
];

let source = readFileSync(target, "utf8");
let injected = 0;

for (const [name, value] of replacements) {
  if (!value) continue;
  const pattern = new RegExp(`(const ${name} = )"";`);
  if (pattern.test(source)) {
    source = source.replace(pattern, `$1${JSON.stringify(value)};`);
    injected += 1;
  } else {
    console.warn(`[inject-oauth-env] could not find ${name} in oauthClients.ts`);
  }
}

if (injected > 0) {
  writeFileSync(target, source);
  console.log(`[inject-oauth-env] baked ${injected} OAuth value(s) into oauthClients.ts`);
} else {
  console.log("[inject-oauth-env] no OAuth env vars set; nothing to inject");
}
