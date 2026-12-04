import { rm } from "node:fs/promises";
import path from "node:path";

// electron-builder caches the prepared executable in <output>/.cache. The cache
// key does not include app.asar, so a rebuild after renderer changes can pair a
// fresh asar with an executable whose embedded integrity hash is stale. Electron
// then refuses to start with "Integrity check failed for asar archive entry".
await rm(path.resolve("release/.cache"), { recursive: true, force: true });
