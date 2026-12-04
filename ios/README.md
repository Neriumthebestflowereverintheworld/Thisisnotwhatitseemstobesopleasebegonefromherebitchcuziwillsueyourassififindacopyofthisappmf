# iOS shell

Native port of the Android WebView host (`android/app/src/main/java/app/neritium/android/`)
so the existing Neritium renderer can ship as an `.ipa`.

The project is described by [`project.yml`](./project.yml) and generated with
[XcodeGen](https://github.com/yonaskolb/XcodeGen); there is no checked-in
`.xcodeproj` to drift out of date.

## Build an IPA

CI (`.github/workflows/release.yml`, `build-ios` job, macOS runner) is the
supported path:

```bash
pnpm build
bash ios/sync-web.sh      # dist/ -> ios/Web/
brew install xcodegen
cd ios && xcodegen generate
```

The workflow archives with `CODE_SIGNING_ALLOWED=NO` and packages
`Payload/Neritium.app` into `Neritium-unsigned.ipa`, uploaded as a build artifact (and
attached to the release on a `v*` tag).

### Installing the unsigned IPA

An unsigned IPA installs only through a sideloading tool that re-signs it with
your Apple ID:

1. Download `Neritium-unsigned.ipa` from the workflow artifacts (or the release).
2. Open it with [Sideloadly](https://sideloadly.io) (Windows/macOS) or AltStore.
3. Sign in with a free Apple ID. The app then runs for 7 days, or one year with a
   paid Apple Developer account (bundle id `app.neritium.ios`).

### Re-signing the IPA by hand

The bundle id is `app.neritium.ios`. With a paid Apple Developer account and the
app registered in the portal, a signing certificate (`Apple Development` or
`Apple Distribution`) exported as `.p12` and its `.mobileprovision` re-sign the
unsigned IPA on any Mac:

```bash
unzip -q Neritium-unsigned.ipa -d out                 # out/Payload/Neritium.app
codesign -f -s "Apple Distribution: Your Name (TEAMID)" \
  --entitlements Neritium.entitlements out/Payload/Neritium.app/Frameworks/*.framework
codesign -f -s "Apple Distribution: Your Name (TEAMID)" \
  --entitlements Neritium.entitlements out/Payload/Neritium.app
cp Neritium.mobileprovision out/Payload/Neritium.app/embedded.mobileprovision
cd out && zip -qry ../Neritium-signed.ipa Payload
```

The entitlements file must at least carry
`application-identifier` = `TEAMID.app.neritium.ios` and the
`com.apple.developer.team-identifier` matching the profile, or install fails on
device. Ad-hoc signing (`codesign -s -`) only works for the simulator.

Signing in CI instead: add `IOS_CERT_P12_BASE64`, `IOS_CERT_PASSWORD`,
`IOS_PROVISION_PROFILE_BASE64` and `IOS_TEAM_ID` secrets, import the identity and
profile into a temporary keychain, and archive without the
`CODE_SIGNING_ALLOWED=NO` overrides. Not wired up by default because it needs
credentials that cannot be committed.

## How it maps to the Android shell

| Android | iOS |
| --- | --- |
| `WebViewAssetLoader` on `https://appassets.androidplatform.net` | [`LocalServer.swift`](./Neritium/LocalServer.swift) serving `Web/` on `127.0.0.1` (real origin, so localStorage/IndexedDB/service workers keep working; `file://` would not) |
| `addJavascriptInterface(NeritiumBridge, "NeritiumAndroid")` | [`NeritiumBridge.swift`](./Neritium/NeritiumBridge.swift) injecting `window.NeritiumAndroid` at document start over `WKScriptMessageHandler`; sync getters read a native-pushed mirror |
| `Media3/ExoPlayer` foreground service | [`PlaybackEngine.swift`](./Neritium/PlaybackEngine.swift) `AVPlayer` + background audio + `MPNowPlayingInfoCenter` + remote commands |
| `CorsProxy`/`httpRequest` (OkHttp) | [`HttpProxy.swift`](./Neritium/HttpProxy.swift) `URLSession`, same host allowlist and `httpResponse` payload |
| Downloads via MediaStore | `URLSession` download into `Documents/Downloads` (Files-app visible) |
| Insets from `WindowInsets` | `safeAreaInsets` pushed as `--inset-*` CSS variables |
| `DiscordRpc.kt` local-socket RPC | Not possible in the iOS sandbox: `discordGetStatus()` reports disconnected |

The renderer is untouched: `src/platform/index.ts` already installs the Android
contract whenever `window.NeritiumAndroid` exists, and
`src/features/player/engine/runtime.ts` selects the native playback runtime from
that same flag.

### Radio and autoplay

"Autoplay similar tracks" (Settings → Playback) and the radio station refill
the queue from the Innertube `next` endpoint. YouTube Music sends no CORS
headers, so the renderer routes that request through `platformFetch`: on iOS it
leaves through `HttpProxy` (`URLSession`), which mirrors the target's own
`Origin` header the way the Kotlin bridge does on Android. The plain browser
`fetch` is used only on the desktop, where Electron runs without CORS
restrictions.

## Playback parity with Windows and Android

The iOS engine now keeps the same renderer-supplied forward queue Android uses
(`audioSetNextQueue`), not just one look-ahead track. That gives iOS native
next/previous, repeat all/one, history, error-skipping and the crossfade
watchdog while the screen is locked and the WebView is suspended. Signed
streams also receive the provider's User-Agent/Origin/Referer headers, so
googlevideo URLs are requested by the same client that signed them.

## Platform limits

These are deliberate platform boundaries rather than missing wiring:

- **Equalizer, pitch and reverb** controls have no effect on iOS. `AVPlayer`
  has no independent pitch shift or EQ/reverb graph; matching the Windows Web
  Audio chain needs a separate `AVAudioEngine`/asset-reader engine.
- **Audio disk cache** (`audioCache*`) remains a no-op; playback streams.
  User downloads still go to the Files-visible Downloads folder.
- **Discord Rich Presence** cannot connect from the iOS sandbox.
- **Listen-party local discovery and local hosting** use LAN UDP/HTTP on
  Windows/Android; iOS currently supports the relay/code path only.
- **Overlay, Touch Bar, Windows taskbar thumbar, Windows Snap and the OTA
  bundle updater** are desktop-shell features; iOS uses the system media
  controls, App Store/sideload updates and its own window.
- Requires iOS 15+.
