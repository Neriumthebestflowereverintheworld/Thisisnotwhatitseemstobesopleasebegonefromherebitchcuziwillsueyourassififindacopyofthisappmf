# Privacy Policy

**Effective date:** 2026-11-17

This policy describes how **Neritium** ("the app", "we") handles information.
Neritium is a cross-platform music player (Windows, Linux, macOS, Android,
iOS). It is designed to keep your data on your device: there is no advertising,
no tracking, and no selling of data to anyone.

## Summary

- Your library, playlists, settings and play history stay **on your device**.
- Account connections (Google/YouTube, Spotify) use OAuth. Tokens are never
  sent to us; the Google session is kept in a local file encrypted with the
  operating system's keychain so playback stays signed in across restarts.
- Optional features (Last.fm scrobbling, Discord status, Party Mode, shared
  playlists, share links) send only what those features need to the services
  named below.
- Crash/performance telemetry exists in the codebase but is **currently
  disabled and sends nothing**.

## Information stored on your device

Playlists, saved tracks, search history, settings, equalizer and visualizer
preferences, and play history are stored locally (app storage such as
IndexedDB / localStorage / platform storage). You can delete them by clearing
the app's data or uninstalling the app.

## Information that leaves your device

**Music streaming.** When you play a track, the app requests audio and metadata
from third-party sources (e.g. YouTube / YouTube Music). Those services
necessarily see standard request information (such as IP address and user
agent) and handle it under their own privacy policies. Neritium does not
operate these services and does not receive a copy of that request data.

**Cover art and metadata.** The app fetches artwork and metadata through our
public proxy endpoints (see *Our services*), which relay the request and
return the response. These relays do not require an account and do not build
profiles of users.

**Optional account connections** (see *Third-party accounts* below): imports
and playback may contact Google, Spotify, Last.fm or Discord directly using
credentials you explicitly connect.

**Updates.** Desktop builds check GitHub Releases for new versions.

## Third-party accounts

Account connections are entirely optional. Anonymous use of the app always
works.

**Google / YouTube** — When you choose "Connect with YouTube", you authorize
Neritium's OAuth client for read access to your YouTube playlists and library
(`youtube.readonly`), account-bound playback availability (`youtube`), and
basic profile info (`openid email profile`). We use this to import your
playlists and liked videos into your local library and to resolve playback
with your account so restricted tracks stay playable. The tokens are kept in
memory for the running app and mirrored to a single local file, encrypted with
the operating system's keychain (Electron `safeStorage`; if the keychain is
unavailable the file is written with owner-only permissions instead), so the
connection survives a restart without another consent screen. They are sent
only to Google's own APIs, and "Disconnect" deletes the stored session. We
never see or receive these tokens.

**Spotify** — When you connect Spotify, you authorize read access to your
playlists and saved songs (`playlist-read-private`, `playlist-read-collaborative`,
`user-library-read`) to import them into your local library. Same session-only
token handling as above.

**Last.fm** — If you enable scrobbling, the app sends track playback
information (artist, track title, timestamps) to Last.fm so it appears in your
Last.fm profile. This happens only after you connect your Last.fm account.

**Discord** — The desktop app can show what you're playing as Discord Rich
Presence through Discord's local RPC socket (visible only to your Discord
friends, handled by Discord itself). Optionally, you can enable a cloud status
link that publishes playback status through our API so a link appears on your
presence; only the currently playing track's public identifiers are relayed.

**Revoking access.** You can disconnect at any time in the app (Settings →
Connections), and you can revoke access centrally at
[Google account permissions](https://myaccount.google.com/permissions) and
[Spotify apps](https://www.spotify.com/account/apps/).

## Party Mode and shared playlists

**Party Mode** lets others control playback of a session through a room code.
Room state and control messages are relayed transiently through our service
and are not built into a permanent profile.

**Shared playlists** store the playlist you choose to share (its title and
track list) on our service so others can open it via the link. Don't share a
playlist if you don't want its contents to be reachable by anyone with the
link.

**Share links** (`link.tryliner.fun`) map a short link to a public track or
playlist reference.

## Telemetry and crash reporting

The codebase contains a telemetry/crash-reporting subsystem, but its sending
layer is a **no-op stub: it is disabled and transmits nothing**. If telemetry
is ever activated, it will be **opt-in** (off by default) and will be limited
to app performance, network health and crash diagnostics — never your
library, playlists, searches, or account data. This policy will be updated
before anything changes.

## Our services

The app talks to these first-party endpoints (hosted on Cloudflare Workers):

| Endpoint | Purpose |
| --- | --- |
| `api.neritium.xyz` | app API, Party Mode relay, shared playlists |
| `covers.tryliner.fun` | cover-art relay |
| `neritium.xyz` | share links |

These require no account and do not track users. Server logs (like any web
server) may temporarily contain standard request metadata and are used only
for operations and abuse prevention.

## What we don't do

- No advertising or ad SDKs.
- No third-party analytics SDKs.
- No selling, renting, or trading of personal information.
- No cross-app tracking or profiling of your listening habits.
- No access to your Google, Spotify, Last.fm or Discord credentials — OAuth
  tokens never pass through our servers (except the website-less flows where
  the exchange happens inside the app itself).

## Third-party services and their policies

Neritium is an independent client. Your use of YouTube/Google, Spotify,
Last.fm and Discord is also governed by their own terms and privacy policies:

- [Google Privacy Policy](https://policies.google.com/privacy)
- [Spotify Privacy Policy](https://www.spotify.com/legal/privacy-policy/)
- [Last.fm Privacy Policy](https://www.last.fm/legal/privacy)
- [Discord Privacy Policy](https://discord.com/privacy)

## Children

The app is not directed at children under 13, and we do not knowingly collect
personal information from children.

## Changes

We may update this policy as the app evolves. Material changes will be
published on the [privacy policy page](https://tryliner.fun/privacy) and the
effective date above will be updated.

## Contact

Questions about privacy: **support@neritium.xyz**
