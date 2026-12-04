# Releases and auto-updates

The source repository is private. Binaries are published to a **separate public
repository** that holds build artifacts and a single `latest.json` manifest —
never source code. The website and every installed app read that manifest
directly, so downloads work with no authentication anywhere in the path.

| What | Where |
| --- | --- |
| Source, issues, CI | `Neritium/neritium` (private) |
| Artifacts + `latest.json` | `Neritium/neritium-releases` (public) |
| Manifest URL | `https://raw.githubusercontent.com/Neritium/neritium-releases/main/latest.json` |
| Release assets | `https://github.com/Neritium/neritium-releases/releases/download/v<version>/<asset>` |

Both values are configurable: repository variable `RELEASES_REPO`
(`owner/name`) for the pipeline, and `RELEASES_REPO` / `RELEASES_MANIFEST_URL`
at app build time for forks and staging. Defaults live in
`src/shared/config/releases.ts` and `site/src/lib/releases.js`.

## Setting it up once

1. Create the public repository `Neritium/neritium-releases` with a `main`
   branch (a README is enough; the pipeline adds `latest.json`).
2. Create a **fine-grained personal access token** scoped to that repository
   only, with `Contents: Read and write` and nothing else.
3. Store it in the **source** repository as the secret `RELEASES_REPO_TOKEN`
   (Settings → Secrets and variables → Actions).
4. Optional: set the repository variable `RELEASES_REPO` if the public
   repository is not `Neritium/neritium-releases`.

No token is required by the app, the website, or any reader of the public
repository — only by the workflow that publishes to it.

## What the pipeline does

`.github/workflows/release.yml`, job `publish-release`, runs on tag pushes
(`v*`) and on pushes to `master`/`mobile`:

1. Downloads the artifacts of all five build jobs.
2. Stages them under stable, versioned names:
   `Neritium-Setup-<v>.exe`, `Neritium-<v>-arm64.dmg` / `Neritium-<v>.dmg`,
   `Neritium-<v>.AppImage`, `Neritium-<v>.deb`, `Neritium-<v>.apk`,
   `Neritium-<v>-unsigned.ipa`.
3. `scripts/build-latest-json.mjs` hashes every artifact (SHA-256), writes
   `latest.json` and `SHA256SUMS.txt`.

   A push to `master` releases exactly the version in `package.json`. The
   workflow refuses to publish a second build at a version that `latest.json`
   already advertises, because installed apps compare versions and would never
   see it. Bump `package.json` (and the iOS marketing version) for every
   release-worthy push.
4. Publishes a GitHub Release `v<version>` on the public repository with those
   assets, authenticated by `RELEASES_REPO_TOKEN`.
5. Commits `latest.json` and `SHA256SUMS.txt` to the public repository's
   `main` branch (retried with a rebase if the branch moved).

Nothing is uploaded to the source repository's own releases.

## `latest.json` schema

```json
{
  "version": "0.9.1",
  "pub_date": "2026-11-19T10:00:00.000Z",
  "notes": "Neritium 0.9.1\n\nFull notes: https://github.com/Neritium/neritium-releases/releases/tag/v0.9.1",
  "assets": {
    "windows-x64": {
      "url": "https://github.com/Neritium/neritium-releases/releases/download/v0.9.1/Neritium-Setup-0.9.1.exe",
      "sha256": "<64 hex chars>",
      "size": 153570163
    },
    "macos-arm64": { "url": "…", "sha256": "…", "size": 0 },
    "macos-x64": { "url": "…", "sha256": "…" },
    "linux-x64": { "url": "…", "sha256": "…" },
    "android": { "url": "…", "sha256": "…" },
    "ios": { "url": "…", "sha256": "…" }
  }
}
```

Rules the readers enforce (`src/shared/release/manifest.ts`):

- `version` must be semver (`1.2.3`, optionally `-prerelease`); a `v` prefix is
  stripped.
- Each asset needs an `https://` `url` and a 64-character hex `sha256`;
  `size` is optional and only used for progress.
- An asset that fails validation is dropped; a manifest with no usable asset is
  treated as "no update".
- Keys are `<platform>-<arch>` for electron builds (`windows-x64`,
  `macos-arm64`, `macos-x64`, `linux-x64`) and platform-wide for mobile
  (`android`, `ios`). There is no cross-architecture fallback: an arm64 Linux
  host does not get the x64 AppImage.

## How the app updates

`electron/release-updater.ts` replaces `electron-updater`, which read
`latest.yml` from the source repository and therefore needed that repository to
be public.

1. Background check 4 s after launch, then every 6 hours; the "Check for
   updates" button asks on demand.
2. Reads `latest.json` (no credentials, no-store), compares `version` with
   `app.getVersion()` numerically (`0.9.10 > 0.9.9`), picks this platform and
   architecture's asset.
3. Downloads with progress to `userData/updates/`, hashing the stream. A byte
   mismatch deletes the partial file and fails the update — an installer that
   does not match the manifest checksum is never executed.
4. Installs:
   - **Windows** — runs the verified NSIS installer with `/S` and quits, so the
     installer replaces the files after the app exits.
   - **macOS** — opens the verified `.dmg` and quits; the user completes the
     drag to Applications.
   - **Linux AppImage** — a detached script waits for the app to exit, swaps the
     AppImage and relaunches it. A `.deb` is opened in the file manager instead
     (the app cannot install packages itself).

Renderer IPC is unchanged (`updater:check-for-updates`, `updater:download-update`,
`updater:quit-and-install` plus the `updater:*` events), so the settings UI and
its tests did not need to change.

## How the website downloads

`site/src/lib/releases.js` fetches the same manifest in the browser and
`Download.svelte` renders the per-platform links from `assets.<key>.url`. If the
manifest cannot be read, the page falls back to the public "latest release"
page rather than shipping dead links. No token, no proxying, no binaries in the
site build.

## Notes and open items

- Builds up to and including 0.9.0 shipped the old updater pointed at the source
  repository. They cannot see releases published to the new repository, so a
  0.9.0 install needs one manual upgrade; everything published from 0.9.1 on
  updates itself.
- `LICENSE`, `PRIVACY.md` and `TERMS.md` are still linked from the website to
  the source repository. If that repository becomes private, publish those
  documents somewhere public and update `site/src/lib/data.js`.
- Rotating the PAT: create a new fine-grained token on the releases repository
  and replace `RELEASES_REPO_TOKEN`. Nothing else changes; the value is never
  stored in code, on the site, or in the app.

## Building releases without GitHub Actions

`scripts/build-agent.mjs` is the local replacement for the `publish-release`
workflow (Actions storage filled up; the artifact upload no longer fits). It
watches the source repository's `master` and, for every new commit, builds the
Windows installer in a throwaway worktree, signs it with the store
certificate, publishes `v<version>` to the public releases repository and
updates `latest.json` + `SHA256SUMS.txt` there. macOS/Linux/APK artifacts stay
at their last published version until they are built somewhere.

```bash
node scripts/build-agent.mjs --once          # scan + build if a new commit exists
node scripts/build-agent.mjs                 # poll every 60s
node scripts/build-agent.mjs --interval 120  # poll every 120s
node scripts/build-agent.mjs --serve 51390   # plus POST /build · GET /status on 127.0.0.1
```

Publishing needs a token with `Contents: read/write` on the releases
repository. The agent resolves it from `RELEASES_GITHUB_TOKEN`, then
`build/agent/github-token.txt` (gitignored), then falls back to the credential
the local git already stores for github.com. Built installers are cached under
`build/agent/artifacts/` so a publishing retry never rebuilds.
