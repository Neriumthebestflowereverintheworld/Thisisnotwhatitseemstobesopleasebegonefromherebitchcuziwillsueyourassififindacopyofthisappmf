// Real product data. Every claim below traces to code in this repository;
// the `evidence` field names the file it was verified against.
import pkg from "../../../package.json";

export const version = pkg.version;

// Downloads and releases live in the public releases repository (artifacts plus
// latest.json only). The source repository is private, so the legal documents
// are published as pages on this site instead of blob links that would 404 —
// scripts/build-legal.mjs renders them from the repo root at build time.
import { latestReleaseUrl, releasesRepoUrl, releasesUrl } from "./releases.js";

export { latestReleaseUrl, releasesRepoUrl as repoUrl, releasesUrl as releaseUrl };

export const licenseUrl = "/license.html";
export const privacyUrl = "/privacy.html";
export const termsUrl = "/terms.html";
export const contactEmail = "support@neritium.xyz";

export const platforms = ["windows", "macos", "linux", "android", "ios"];

// Build formats come from the app's electron-builder config (package.json
// "build") plus the Android/iOS jobs in .github/workflows/release.yml.
const macTargets = (pkg.build?.mac?.target ?? [])
  .map((t) => (typeof t === "string" ? t : t.target))
  .filter(Boolean);

export const builds = [
  { name: "windows", format: "installer" },
  { name: "macos", format: macTargets.join(", ") || "dmg" },
  { name: "linux", format: (pkg.build?.linux?.target ?? []).join(", ") },
  { name: "android", format: "apk" },
  { name: "ios", format: "xcode" },
];

// src/languages/locales/*.json
export const locales = ["de", "en", "es", "fr", "it", "pl", "pt", "ru", "tr", "uk"];

// src/features/settings/sync/preferences.ts (ACCENT_VARIANTS)
export const accentCount = 13;

export const features = [
  {
    n: "01",
    title: "Lyrics that land on the word",
    body:
      "Lyrics highlight word by word, down to the syllable when the source provides timings, and a per-track offset control keeps them locked to the track.",
    meta: "sync: word_level / syllable_level",
    evidence: "src/features/lyrics/store/lyricsCache.ts",
  },
  {
    n: "02",
    title: "Crossfade with the screen off",
    body:
      "The engine crossfades into the next track and keeps twelve tracks queued ahead, so crossfade, radio and autoplay keep running after the screen goes dark.",
    meta: "engine: 12-track preload",
    evidence: "src/features/player/engine/androidPlayerRuntime.ts",
  },
  {
    n: "03",
    title: "Import the library you already have",
    body:
      "Connect Spotify, Apple Music, SoundCloud, YouTube or Deezer and pull the playlists and liked songs you already own into the app. Read-only, and optional.",
    meta: "sources: 5",
    evidence: "src/features/library/services/import/sources",
  },
  {
    n: "04",
    title: "Download for offline listening",
    body: "Save any track to the device and play it back with no network connection.",
    meta: "offline",
    evidence: "src/features/player/engine/downloadTrack.ts",
  },
  {
    n: "05",
    title: "Party Mode",
    body:
      "Share a room code and let friends control what plays next from their own phones. Playback stays on the host device.",
    meta: "rooms",
    evidence: "src/features/party/partyRelay.ts",
  },
  {
    n: "06",
    title: "Presence and scrobbling",
    body:
      "Show what is playing as Discord Rich Presence, share a status link, and scrobble every track to Last.fm. Each one stays off until you turn it on.",
    meta: "discord + last.fm",
    evidence: "src/features/discord, src/features/lastfm",
  },
  {
    n: "07",
    title: "Stems, EQ, pitch and a sleep timer",
    body:
      "Split a track into vocals, drums, bass and other stems, shape the sound with the equalizer, change pitch and tempo, and let the sleep timer end the night.",
    meta: "stems: 4",
    evidence: "src/features/stems/api.ts",
  },
  {
    n: "08",
    title: "Yours to dress",
    body: "Thirteen accent variants, and the interface speaks ten languages.",
    meta: "accents: 13 · languages: 10",
    evidence: "src/features/settings/sync/preferences.ts",
  },
];

// Answers verified against LICENSE, the privacy policy and the code paths
// named in the features above.
export const questions = [
  {
    q: "Is Neritium free?",
    a: "Free for personal, private and non-commercial use. Neritium is closed source: the code is not published, and selling it, publishing forks, redistributing the builds, or reusing its core code in other products are not allowed.",
    link: { label: "license", href: licenseUrl },
  },
  {
    q: "Do I need an account?",
    a: "No. Playback, search, playlists and Party Mode all work signed out. The optional account connects are read-only and exist to import the playlists you already have.",
  },
  {
    q: "Can I listen offline?",
    a: "Yes. Any track can be saved to the device and played with no network connection.",
  },
  {
    q: "Where does my data live?",
    a: "On your device. The library is stored locally and connected-account tokens stay in session storage. The privacy policy lists every endpoint the app talks to.",
    link: { label: "privacy policy", href: privacyUrl },
  },
  {
    q: "Are there ads or trackers?",
    a: "No. There are no ads, no analytics SDKs and no tracking. The code contains a telemetry subsystem whose sender is disabled and transmits nothing.",
    link: { label: "privacy policy", href: privacyUrl },
  },
  {
    q: "Which platforms does it run on?",
    a: "Windows, macOS, Linux, Android and iOS. Every release on GitHub ships builds for all five.",
    link: { label: "releases", href: releasesUrl },
  },
];
