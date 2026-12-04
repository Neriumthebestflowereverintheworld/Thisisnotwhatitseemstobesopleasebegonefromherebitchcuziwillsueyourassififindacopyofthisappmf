# GATES — Neritium change plan, batch 1

Scope: the copy/contact and iOS-download items from the plan. Feature work
(stem separation, caching, tagger, tempo matching, iframe, local model, domain
move, web-player fixes) is not in this batch and is not claimed.

## G1 — Contact address is support@neritium.xyz everywhere
CHECK: git grep -n "dev@tryliner.fun\|support@tryliner.fun" -- . ':!*.test.ts'
EXPECT: no matches

## G2 — Legal pages regenerated from the edited documents
CHECK: node site/scripts/build-legal.mjs
EXPECT: legal: wrote public/privacy.html

## G3 — iOS download asks before handing over the unsigned IPA
CHECK: git grep -n "sideload" -- site/src/lib/Download.svelte
EXPECT: sideload text present

## G4 — Site builds and emits the three legal pages
CHECK: pnpm --filter @neritium/site run build
EXPECT: built in

## G5 — App typecheck stays clean
CHECK: npx tsc -b
EXPECT: exit 0

## Browser checks (manual, 2026-11-25, 127.0.0.1:5174)

- [x] G6 — Site renders at all (fixed: `data.js` used `releaseUrl` without binding it).
- [x] G7 — iOS row opens a `role=dialog` / `aria-modal=true` dialog with the sideloading copy.
- [x] G8 — Cancel closes it and returns focus to the iOS row.
- [x] G9 — Escape closes it and returns focus to the iOS row.
- [x] G10 — “Download the .ipa” points at the release asset (HTTP 200) with `target=_blank`.
- [x] G11 — Dialog fits 390×714: 325×432 at x=24, no horizontal overflow.
- [x] G12 — Tab and Shift+Tab cycle inside the dialog and do not reach the page behind it.

# GATES — batch 2 (pull + app fixes)

## G13 — The newest line is the one checked out
CHECK: git rev-list --count HEAD..origin/master
EXPECT: 0 (origin/master a6e06b0, v1.2.17; origin/main is 163 commits behind it)

## G14 — App typecheck
CHECK: npx tsc -b
EXPECT: exit 0

## G15 — Whole test suite
CHECK: pnpm exec vitest run
EXPECT: 170 files, 1120 tests, 0 failed

## G16 — Renderer and site bundle
CHECK: vite build --mode web && pnpm --dir site run build
EXPECT: exit 0 for both; site emits dist/index.html

## G17 — Legal pages carry the narrowed §3
CHECK: node site/scripts/build-legal.mjs && grep -c "private fork used for that contribution workflow" site/dist/license.html
EXPECT: 1

## G18 — Audio cache eviction never decodes blobs
CHECK: vitest run src/shared/storage/storage.test.ts
EXPECT: "keeps eviction metadata free of audio blobs" + "bounds the artist metadata cache" pass

## G19 — Updater failure states are visible, silent install pins its directory
CHECK: vitest run electron/release-updater.test.ts src/features/updater/store/updaterStore.test.ts
EXPECT: 18 tests pass, including /D install-dir and no-installer-API error cases

# GATES — batch 3 (runtime proof)

## G20 — Real v4 -> v5 migration in Chromium
CHECK: harness page (vite, 127.0.0.1:5199) built a v4 DB with 100/200/300-byte audio blobs, then loaded src/shared/storage/neritiumDb.ts
EXPECT: 10/10 checks pass: DB v5 + audioMeta rows (200/300/100, timestamps 2000/3000/1000, no blob), old audio store returns audio/ogg blob, touchAudio moves the row to the LRU tail, eviction at 556 B drops "mid" (200 B) with cursors only on audioMeta, clearStorageCategories(["audio"]) empties both stores, smart shuffle 25x120 permutations with no repeats
EVIDENCE: passed 10, failed 0 (Chromium)

## G21 — Real Electron window throttling
CHECK: electron harness on Electron 44, hidden BrowserWindow with a 20 s silent WAV
EXPECT: getBackgroundThrottling: true -> (playing) false -> (pause) true -> (playing) false -> (navigation) true
EVIDENCE: {"initial":true,"afterLoad":true,"play":"played","whilePlaying":false,"afterPause":true,"whilePlayingAgain":false,"afterNavigation":true}

## G22 — Built app main process boots
CHECK: NERITIUM_DEBUG_THROTTLING=1 electron . --user-data-dir=<temp>
EXPECT: no uncaught exception, no main error, no unhandled rejection; renderer loads; process stays up until stopped
EVIDENCE: app ran 10 s; only expected overlay shortcut and Electron security warnings

## G23 — Static checks after the runtime work
CHECK: npx tsc -b && pnpm exec vitest run
EXPECT: exit 0; 171 files, 1128 tests
