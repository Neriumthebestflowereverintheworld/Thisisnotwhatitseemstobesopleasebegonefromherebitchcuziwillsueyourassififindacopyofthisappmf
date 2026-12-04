import AVFoundation
import Foundation
import MediaPlayer
import UIKit

final class PlaybackEngine {
    static let shared = PlaybackEngine()

    private var player = AVPlayer()
    private var currentItem: AVPlayerItem?

    // Overlapping crossfade: a second, silent player holds the incoming song
    // while the two volumes blend on the main run loop (see crossfadeLoad).
    private var userVolume: Double = 1
    private var transitionPlayer: AVPlayer?
    private var transitionItem: AVPlayerItem?
    private var crossfadeTrackId: String?
    private var crossfadePayload: [String: Any]?
    private var crossfadeStartedAt: Date?
    private var crossfadeDurationMs: Double = 0
    private var crossfadeTimer: Timer?
    private var crossfadeEpoch = 0
    private var trackId: String?
    private var title = ""
    private var artist = ""
    private var album = ""
    private var coverUrl: String?
    private var nextQueue: [String] = []
    private var autoAdvanceEnabled = false
    private var previousTrackPayload: String?
    private var history: [String] = []
    private var currentPayloadJSON: String?
    private var crossfadePayloadJSON: String?
    private var repeatMode = "off"
    private var loopFirstPayload: String?
    private var crossfadeEnabled = false
    private var crossfadeWindowMs: Double = 8_000
    private var status = "idle"
    private var errorMessage: String?
    private var desiredRate: Double = 1
    private var payloadDurationMs: Double = 0
    private var wantsPlay = false
    private var interrupted = false
    private var ended = false
    private var consecutiveErrors = 0

    private var tickTimer: Timer?
    private var tickCount = 0
    private var sleepTimer: Timer?
    private var endObserver: NSObjectProtocol?
    private var failObserver: NSObjectProtocol?

    private init() {
        player.actionAtItemEnd = .pause
        player.volume = 1
        registerRemoteCommands()
        observeInterruptions()
        startTicking()
    }


    func load(_ payloadJSON: String, autoplay: Bool = true, preserveQueue: Bool = false) {
        guard
            let data = payloadJSON.data(using: .utf8),
            let raw = try? JSONSerialization.jsonObject(with: data),
            let payload = raw as? [String: Any],
            let urlString = payload["url"] as? String,
            let url = URL(string: urlString),
            let loadedTrackId = payload["trackId"] as? String,
            !loadedTrackId.isEmpty,
            !urlString.isEmpty
        else {
            return
        }

        if !preserveQueue {
            nextQueue.removeAll()
            previousTrackPayload = nil
        }
        // Re-loading a track that is already in the forward queue (skip,
        // crossfade promotion, a manual play of a queued item) must not leave
        // the same payload in line to play twice.
        nextQueue.removeAll { payloadTrackId($0).map { $0 == loadedTrackId } ?? false }
        if let outgoing = currentPayloadJSON,
           let outgoingId = trackId,
           outgoingId != loadedTrackId {
            history.append(outgoing)
            if history.count > 50 { history.removeFirst(history.count - 50) }
        }
        currentPayloadJSON = payloadJSON
        cancelCrossfade()
        // donate to Siri so "play on Neritium" suggestions carry the track name
        NeritiumHost.shared.donateAssistantActivity(query: payload["title"] as? String)
        teardownObservers()
        trackId = loadedTrackId
        title = payload["title"] as? String ?? ""
        artist = payload["artist"] as? String ?? ""
        album = payload["album"] as? String ?? "Neritium"
        coverUrl = payload["coverUrl"] as? String
        payloadDurationMs = PlaybackEngine.number(payload["durationMs"])
        let startMs = PlaybackEngine.number(payload["startMs"])
        errorMessage = nil
        ended = false
        wantsPlay = autoplay
        status = "buffering"

        let asset = AVURLAsset(url: url, options: assetOptions(payload))
        let item = AVPlayerItem(asset: asset)
        item.audioTimePitchAlgorithm = .spectral
        currentItem = item

        observe(item: item)

        player.replaceCurrentItem(with: item)
        player.seek(
            to: CMTime(seconds: max(0, startMs) / 1000, preferredTimescale: 600),
            toleranceBefore: .zero,
            toleranceAfter: .zero
        ) { [weak self] _ in
            guard let self, self.wantsPlay else { return }
            self.player.playImmediately(atRate: Float(self.desiredRate))
        }

        loadArtwork()
        updateNowPlaying()
        pushState()
    }

    func pause() {
        cancelCrossfade()
        wantsPlay = false
        interrupted = false
        player.pause()
        status = "paused"
        updateNowPlaying()
        pushState()
    }

    func resume() {
        guard currentItem != nil else { return }
        wantsPlay = true
        interrupted = false
        ended = false
        player.volume = Float(userVolume)
        player.playImmediately(atRate: Float(desiredRate))
        status = "playing"
        updateNowPlaying()
        pushState()
    }

    func seek(_ positionMs: Double) {
        guard currentItem != nil else { return }
        cancelCrossfade()
        let target = max(0, positionMs)
        player.seek(
            to: CMTime(seconds: target / 1000, preferredTimescale: 600),
            toleranceBefore: CMTime(seconds: 0.05, preferredTimescale: 600),
            toleranceAfter: CMTime(seconds: 0.05, preferredTimescale: 600)
        )
        ended = false
        updateNowPlaying()
        pushState()
    }

    func stop() {
        cancelCrossfade()
        wantsPlay = false
        interrupted = false
        ended = false
        player.pause()
        player.replaceCurrentItem(with: nil)
        teardownObservers()
        currentItem = nil
        trackId = nil
        title = ""
        artist = ""
        album = ""
        coverUrl = nil
        errorMessage = nil
        payloadDurationMs = 0
        nextQueue.removeAll()
        autoAdvanceEnabled = false
        previousTrackPayload = nil
        history.removeAll()
        currentPayloadJSON = nil
        crossfadePayloadJSON = nil
        repeatMode = "off"
        loopFirstPayload = nil
        status = "idle"
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        pushState()
    }

    func setVolume(_ volume: Double) {
        userVolume = max(0, min(1, volume))
        if let startedAt = crossfadeStartedAt, crossfadeDurationMs > 0 {
            let progress = Date().timeIntervalSince(startedAt) * 1000 / crossfadeDurationMs
            applyCrossfadeVolumes(progress: progress)
        } else {
            player.volume = Float(userVolume)
        }
    }

    /// Transient transition/crossfade level. Never changes `userVolume`, so a
    /// native auto-advance restores the real volume instead of inheriting a
    /// fade-out level while JavaScript is suspended.
    func setFadeVolume(_ volume: Double) {
        let clamped = max(0, min(1, volume))
        if let startedAt = crossfadeStartedAt, crossfadeDurationMs > 0 {
            // The blend owns both players; ignore a stale sequential fade.
            let progress = Date().timeIntervalSince(startedAt) * 1000 / crossfadeDurationMs
            applyCrossfadeVolumes(progress: progress)
            return
        }
        player.volume = Float(clamped)
    }

    func setNextTrack(_ payloadJSON: String?, autoAdvance: Bool) {
        let validated = validatedTrackPayload(payloadJSON)
        nextQueue = validated.map { [$0] } ?? []
        autoAdvanceEnabled = autoAdvance
    }

    /// Native forward queue supplied by the renderer. Android keeps this list
    /// so playback, crossfade and radio auto-advance continue after the app is
    /// backgrounded and the WebView is frozen; iOS now follows the same rule.
    func setNextQueue(_ payloadsJSON: String?, autoAdvance: Bool) {
        var queue: [String] = []
        if let payloadsJSON,
           let data = payloadsJSON.data(using: .utf8),
           let raw = try? JSONSerialization.jsonObject(with: data),
           let values = raw as? [Any] {
            for value in values {
                guard let candidate = value as? String else { continue }
                if let validated = validatedTrackPayload(candidate) {
                    queue.append(validated)
                }
            }
        }
        nextQueue = queue
        autoAdvanceEnabled = autoAdvance
    }

    func setPreviousTrack(_ payloadJSON: String?) {
        previousTrackPayload = validatedTrackPayload(payloadJSON)
    }

    func setLoopState(_ repeatMode: String, firstPayload: String?) {
        let normalized = repeatMode.lowercased()
        self.repeatMode = ["off", "all", "one"].contains(normalized) ? normalized : "off"
        loopFirstPayload = validatedTrackPayload(firstPayload)
    }

    /// Native playback cannot watch the JS transition timer; the ticker below
    /// arms the same blend near the end of the song, so the ramp survives the
    /// screen locking and the WebView being suspended.
    func setCrossfade(_ enabled: Bool, windowMs: Double) {
        crossfadeEnabled = enabled
        crossfadeWindowMs = min(max(windowMs, 2_000), 12_000)
    }

    /// A resolved googlevideo URL is signed for the client that produced it.
    /// The renderer supplies the provider's User-Agent/Origin/Referer with the
    /// payload; passing only a generic UA makes YouTube answer 403. Cached or
    /// direct streams simply use the fallback UA.
    private func assetOptions(_ payload: [String: Any]) -> [String: Any] {
        var headers: [String: String] = ["User-Agent": HttpProxy.userAgent]
        if let supplied = payload["headers"] as? [String: String] {
            for (key, value) in supplied where !value.isEmpty {
                headers[key] = value
            }
        } else if let supplied = payload["headers"] as? [String: Any] {
            for (key, value) in supplied {
                if let text = value as? String, !text.isEmpty { headers[key] = text }
            }
        }
        return ["AVURLAssetHTTPHeaderFieldsKey": headers]
    }

    private func validatedTrackPayload(_ payloadJSON: String?) -> String? {
        guard
            let payloadJSON,
            let data = payloadJSON.data(using: .utf8),
            let raw = try? JSONSerialization.jsonObject(with: data),
            let payload = raw as? [String: Any],
            let url = payload["url"] as? String,
            url.hasPrefix("http"),
            let trackId = payload["trackId"] as? String,
            !trackId.isEmpty
        else {
            return nil
        }
        return payloadJSON
    }

    private func popNextPayload() -> String? {
        while !nextQueue.isEmpty {
            let candidate = nextQueue.removeFirst()
            if validatedTrackPayload(candidate) != nil { return candidate }
        }
        if repeatMode == "all", let first = loopFirstPayload {
            return first
        }
        return nil
    }

    private func payloadTrackId(_ payloadJSON: String) -> String? {
        guard
            let data = payloadJSON.data(using: .utf8),
            let raw = try? JSONSerialization.jsonObject(with: data),
            let payload = raw as? [String: Any]
        else { return nil }
        return payload["trackId"] as? String
    }

    func skipToNext() {
        guard let payload = popNextPayload() else {
            emitCommand(["type": "next"])
            return
        }
        let shouldPlay = wantsPlay
        load(payload, autoplay: shouldPlay, preserveQueue: true)
        if let trackId {
            NeritiumHost.shared.emit(
                "playbackNextAdvanced",
                PlaybackEngine.json(["trackId": trackId]) ?? "{}"
            )
        }
    }

    func skipToPrevious() {
        if currentPositionMs() > 3_000 {
            seek(0)
            return
        }
        var previous = history.popLast() ?? previousTrackPayload
        if previous == nil, repeatMode == "all" {
            previous = loopFirstPayload
        }
        guard let previous else {
            seek(0)
            return
        }
        previousTrackPayload = nil
        let leaving = currentPayloadJSON
        let shouldPlay = wantsPlay
        load(previous, autoplay: shouldPlay, preserveQueue: true)
        if let leaving,
           let leavingId = payloadTrackId(leaving),
           let newTrackId = trackId,
           leavingId != newTrackId {
            nextQueue.removeAll { payloadTrackId($0).map { $0 == leavingId } ?? false }
            nextQueue.insert(leaving, at: 0)
        }
        if let trackId {
            NeritiumHost.shared.emit(
                "playbackPreviousAdvanced",
                PlaybackEngine.json(["trackId": trackId]) ?? "{}"
            )
        }
    }

    func setSpeed(_ rate: Double) {
        desiredRate = min(2, max(0.5, rate))
        if player.timeControlStatus != .paused {
            player.rate = Float(desiredRate)
        }
        updateNowPlaying()
    }

    func setPitch(_ semitones: Double) {
        _ = semitones
    }

    func setReverb(_ level: Double) {
        _ = level
    }

    func sleepAt(_ deadlineMs: Double) {
        sleepTimer?.invalidate()
        sleepTimer = nil
        guard deadlineMs > 0 else { return }

        let delay = (deadlineMs - Date().timeIntervalSince1970 * 1000) / 1000
        if delay <= 0 {
            fireSleepTimer()
            return
        }
        let timer = Timer(timeInterval: delay, repeats: false) { [weak self] _ in
            self?.fireSleepTimer()
        }
        RunLoop.main.add(timer, forMode: .common)
        sleepTimer = timer
    }

    // MARK: - Overlapping crossfade

    /// Prepares the incoming song on a silent second player. Mirrors the
    /// Android transition player: the blend runs from here on the main run
    /// loop, so it keeps working while the app is backgrounded.
    func crossfadeLoad(_ payloadJSON: String) {
        guard
            let data = payloadJSON.data(using: .utf8),
            let raw = try? JSONSerialization.jsonObject(with: data),
            let payload = raw as? [String: Any],
            let urlString = payload["url"] as? String,
            let url = URL(string: urlString),
            let loadedTrackId = payload["trackId"] as? String,
            !loadedTrackId.isEmpty,
            !urlString.isEmpty
        else {
            return
        }

        cancelCrossfade()

        let asset = AVURLAsset(url: url, options: assetOptions(payload))
        let item = AVPlayerItem(asset: asset)
        item.audioTimePitchAlgorithm = .spectral
        let incoming = AVPlayer(playerItem: item)
        incoming.actionAtItemEnd = .pause
        incoming.volume = 0
        incoming.playImmediately(atRate: Float(desiredRate))

        transitionItem = item
        transitionPlayer = incoming
        crossfadePayload = payload
        crossfadePayloadJSON = payloadJSON
        crossfadeTrackId = loadedTrackId
    }

    /// Starts (or restarts) the blend once the incoming player is ready.
    func crossfadeStart(_ durationMs: Double) {
        guard transitionPlayer != nil, transitionItem != nil, durationMs > 0 else {
            cancelCrossfade()
            return
        }
        crossfadeDurationMs = min(max(durationMs, 500), 30_000)
        crossfadeEpoch += 1
        waitForTransition(epoch: crossfadeEpoch, waitedMs: 0)
    }

    func crossfadeCancel() {
        cancelCrossfade()
    }

    private func waitForTransition(epoch: Int, waitedMs: Int) {
        guard epoch == crossfadeEpoch else { return }
        guard let incoming = transitionPlayer, let item = transitionItem else { return }
        let ready = incoming.timeControlStatus == .playing || item.status == .readyToPlay
        if ready {
            crossfadeStartedAt = Date()
            scheduleRampTick(epoch: epoch)
            return
        }
        if waitedMs >= 5_000 {
            // Fall back to the sequential path; the outgoing song keeps playing.
            cancelCrossfade()
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
            self?.waitForTransition(epoch: epoch, waitedMs: waitedMs + 50)
        }
    }

    private func scheduleRampTick(epoch: Int) {
        crossfadeTimer?.invalidate()
        let timer = Timer(timeInterval: 1.0 / 60.0, repeats: true) { [weak self] _ in
            self?.runRampTick(epoch: epoch)
        }
        RunLoop.main.add(timer, forMode: .common)
        crossfadeTimer = timer
    }

    private func runRampTick(epoch: Int) {
        guard epoch == crossfadeEpoch else { return }
        guard let incoming = transitionPlayer, let startedAt = crossfadeStartedAt else { return }
        let elapsedMs = Date().timeIntervalSince(startedAt) * 1000
        let t = min(1, max(0, elapsedMs / crossfadeDurationMs))
        applyCrossfadeVolumes(progress: t)

        if t >= 1 {
            promoteCrossfade(epoch: epoch)
        }
    }

    private func applyCrossfadeVolumes(progress: Double) {
        guard let incoming = transitionPlayer else { return }
        let t = min(1, max(0, progress))
        let angle = t * Double.pi / 2
        player.volume = Float(userVolume * cos(angle))
        incoming.volume = Float(userVolume * sin(angle))
    }

    /// Hands playback over to the incoming player at full volume.
    private func promoteCrossfade(epoch: Int) {
        guard
            epoch == crossfadeEpoch,
            let incoming = transitionPlayer,
            let item = transitionItem
        else { return }

        crossfadeEpoch += 1
        crossfadeTimer?.invalidate()
        crossfadeTimer = nil

        let promotedId = crossfadeTrackId
        let payload = crossfadePayload
        let outgoingPayload = currentPayloadJSON
        let outgoingId = trackId

        if let outgoingPayload,
           let outgoingId,
           let promotedId,
           outgoingId != promotedId {
            history.append(outgoingPayload)
            if history.count > 50 { history.removeFirst(history.count - 50) }
        }
        if let promotedId {
            nextQueue.removeAll { payloadTrackId($0).map { $0 == promotedId } ?? false }
        }
        currentPayloadJSON = crossfadePayloadJSON
        previousTrackPayload = nil
        trackId = promotedId
        title = payload?["title"] as? String ?? ""
        artist = payload?["artist"] as? String ?? ""
        album = payload?["album"] as? String ?? "Neritium"
        coverUrl = payload?["coverUrl"] as? String
        payloadDurationMs = PlaybackEngine.number(payload?["durationMs"])
        errorMessage = nil
        ended = false
        wantsPlay = true
        status = "playing"

        teardownObservers()
        observe(item: item)

        let outgoing = player
        player = incoming
        currentItem = item
        player.volume = Float(userVolume)

        transitionPlayer = nil
        transitionItem = nil
        crossfadeTrackId = nil
        crossfadePayload = nil
        crossfadePayloadJSON = nil
        crossfadeStartedAt = nil

        outgoing.pause()
        outgoing.replaceCurrentItem(with: nil)

        loadArtwork()
        updateNowPlaying()
        pushState()
        if let promotedId {
            NeritiumHost.shared.emit("crossfadeCompleted", NeritiumHost.jsQuote(promotedId))
        }
    }

    private func cancelCrossfade() {
        crossfadeEpoch += 1
        crossfadeTimer?.invalidate()
        crossfadeTimer = nil
        crossfadeStartedAt = nil
        crossfadeTrackId = nil
        crossfadePayload = nil
        crossfadePayloadJSON = nil
        transitionPlayer?.pause()
        transitionPlayer?.replaceCurrentItem(with: nil)
        transitionPlayer = nil
        transitionItem = nil
        player.volume = Float(userVolume)
    }

    func stateJSON() -> String {
        var state: [String: Any] = [
            "ok": true,
            "status": status,
            "positionMs": Int(PlaybackEngine.rounded(currentPositionMs())),
            "durationMs": Int(PlaybackEngine.rounded(currentDurationMs())),
            "bufferedMs": Int(PlaybackEngine.rounded(bufferedMs())),
            "playbackRate": desiredRate,
            "crossfading": crossfadeStartedAt != nil || transitionPlayer != nil,
            "at": Int(Date().timeIntervalSince1970 * 1000),
        ]
        if let trackId {
            state["trackId"] = trackId
        } else {
            state["trackId"] = NSNull()
        }
        if let errorMessage {
            state["error"] = errorMessage
        } else {
            state["error"] = NSNull()
        }
        return PlaybackEngine.json(state) ?? "{}"
    }


    private func startTicking() {
        let timer = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in
            self?.tick()
        }
        RunLoop.main.add(timer, forMode: .common)
        tickTimer = timer
    }

    private func tick() {
        tickCount &+= 1
        guard trackId != nil else {
            if status != "idle" {
                status = "idle"
                pushState()
            }
            return
        }

        if let item = currentItem {
            switch item.status {
            case .failed:
                fail(item.error?.localizedDescription ?? "Audio playback error")
            case .unknown:
                status = ended ? "ended" : "buffering"
            case .readyToPlay:
                if ended {
                    status = "ended"
                } else if !wantsPlay || interrupted {
                    status = "paused"
                } else {
                    switch player.timeControlStatus {
                    case .playing:
                        status = "playing"
                        errorMessage = nil
                        consecutiveErrors = 0
                    case .waitingToPlayAtSpecifiedRate:
                        status = "buffering"
                    default:
                        status = "buffering"
                    }
                }
            @unknown default:
                status = "buffering"
            }
        }

        if status == "playing" {
            maybeStartNativeCrossfade()
        }
        // The background keepalive audio element can take over the system
        // now-playing item; refresh ours periodically while playing.
        if status == "playing", tickCount % 8 == 0 {
            updateNowPlaying()
        }
        pushState()
    }

    private func durationMsFromPayload(_ payloadJSON: String) -> Double {
        guard
            let data = payloadJSON.data(using: .utf8),
            let raw = try? JSONSerialization.jsonObject(with: data),
            let payload = raw as? [String: Any]
        else { return 0 }
        return PlaybackEngine.number(payload["durationMs"])
    }

    /// Arms the crossfade without JavaScript. The JS runtime normally calls
    /// `audioCrossfadeLoad`/`audioCrossfadeStart` while the app is foregrounded;
    /// once the screen locks that timer is suspended, so this ticker is the iOS
    /// counterpart of Android's native crossfade watchdog.
    private func maybeStartNativeCrossfade() {
        guard
            crossfadeEnabled,
            crossfadeTrackId == nil,
            transitionPlayer == nil,
            crossfadeStartedAt == nil,
            wantsPlay,
            autoAdvanceEnabled,
            repeatMode != "one",
            status == "playing",
            let next = nextQueue.first
        else { return }

        let duration = currentDurationMs()
        guard duration > 0 else { return }
        let remaining = duration - currentPositionMs()
        guard remaining > 0, remaining <= 12_000 else { return }

        var window = min(crossfadeWindowMs, remaining)
        let nextDuration = durationMsFromPayload(next)
        if nextDuration > 2_000 {
            window = min(window, nextDuration - 2_000)
        }
        guard window >= 2_000 else { return }

        crossfadeLoad(next)
        crossfadeStart(window)
    }

    private func handleEnded() {
        // The outgoing player in a blend ends while the incoming player is
        // promoted; advancing here would skip the song that is fading in. If
        // the end arrives before the ramp timer finishes (iOS can throttle
        // timers while locked), promote now instead of leaving silence.
        if transitionPlayer != nil {
            promoteCrossfade(epoch: crossfadeEpoch)
            return
        }

        if wantsPlay, repeatMode == "one" {
            ended = false
            status = "playing"
            player.seek(
                to: .zero,
                toleranceBefore: .zero,
                toleranceAfter: .zero
            ) { [weak self] _ in
                guard let self else { return }
                self.player.playImmediately(atRate: Float(self.desiredRate))
            }
            updateNowPlaying()
            pushState()
            if let trackId {
                NeritiumHost.shared.emit(
                    "playbackAutoAdvanced",
                    PlaybackEngine.json(["trackId": trackId]) ?? "{}"
                )
            }
            return
        }

        if wantsPlay, autoAdvanceEnabled, let next = popNextPayload() {
            load(next, autoplay: true, preserveQueue: true)
            if let trackId {
                NeritiumHost.shared.emit(
                    "playbackAutoAdvanced",
                    PlaybackEngine.json(["trackId": trackId]) ?? "{}"
                )
            }
            return
        }

        ended = true
        wantsPlay = false
        status = "ended"
        player.pause()
        updateNowPlaying()
        pushState()
    }

    private func fail(_ message: String) {
        errorMessage = message
        consecutiveErrors += 1
        // Match the desktop/Android queue: one bad stream must not kill the
        // session while the WebView is suspended. Skip up to three bad items,
        // then surface the error instead of spinning forever.
        if wantsPlay,
           autoAdvanceEnabled,
           consecutiveErrors <= 3,
           let next = popNextPayload() {
            load(next, autoplay: true, preserveQueue: true)
            if let trackId {
                NeritiumHost.shared.emit(
                    "playbackAutoAdvanced",
                    PlaybackEngine.json(["trackId": trackId]) ?? "{}"
                )
            }
            return
        }
        status = "error"
        wantsPlay = false
        pushState()
    }

    private func fireSleepTimer() {
        sleepTimer = nil
        pause()
        NeritiumHost.shared.emit("sleepTimerFired", "{}")
    }

    private func pushState() {
        NeritiumHost.shared.push("audio", stateJSON())
    }


    private func currentPositionMs() -> Double {
        let seconds = player.currentTime().seconds
        guard seconds.isFinite else { return 0 }
        return max(0, seconds * 1000)
    }

    private func currentDurationMs() -> Double {
        if let seconds = currentItem?.duration.seconds, seconds.isFinite, seconds > 0 {
            return seconds * 1000
        }
        return payloadDurationMs
    }

    private func bufferedMs() -> Double {
        guard
            let range = currentItem?.loadedTimeRanges.last?.timeRangeValue
        else { return 0 }
        let end = range.start.seconds + range.duration.seconds
        guard end.isFinite else { return 0 }
        return max(0, end * 1000)
    }


    private func updateNowPlaying() {
        guard trackId != nil else {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            return
        }

        var info: [String: Any] = [
            MPMediaItemPropertyTitle: title,
            MPMediaItemPropertyArtist: artist,
            MPMediaItemPropertyAlbumTitle: album,
            MPMediaItemPropertyPlaybackDuration: currentDurationMs() / 1000,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: currentPositionMs() / 1000,
            MPNowPlayingInfoPropertyPlaybackRate: status == "playing" ? desiredRate : 0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
        ]
        if let artwork = artwork {
            info[MPMediaItemPropertyArtwork] = artwork
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private var artwork: MPMediaItemArtwork?

    private func loadArtwork() {
        artwork = nil
        guard let coverUrl, let url = URL(string: coverUrl) else { return }
        URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            guard
                let self,
                let data,
                let image = UIImage(data: data)
            else { return }
            let resized = PlaybackEngine.resize(image, to: CGSize(width: 512, height: 512))
            let mediaArtwork = MPMediaItemArtwork(boundsSize: resized.size) { _ in resized }
            DispatchQueue.main.async {
                guard self.coverUrl == coverUrl else { return }
                self.artwork = mediaArtwork
                self.updateNowPlaying()
            }
        }.resume()
    }

    private static func resize(_ image: UIImage, to size: CGSize) -> UIImage {
        let renderer = UIGraphicsImageRenderer(size: size)
        return renderer.image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
    }


    private func registerRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()

        center.playCommand.addTarget { [weak self] _ in
            self?.resume()
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            self?.pause()
            return .success
        }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            guard let self else { return .commandFailed }
            if self.status == "playing" {
                self.pause()
            } else {
                self.resume()
            }
            return .success
        }
        center.nextTrackCommand.addTarget { [weak self] _ in
            self?.skipToNext()
            return .success
        }
        center.previousTrackCommand.addTarget { [weak self] _ in
            self?.skipToPrevious()
            return .success
        }
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard
                let self,
                let positionEvent = event as? MPChangePlaybackPositionCommandEvent
            else { return .commandFailed }
            self.seek(positionEvent.positionTime * 1000)
            self.emitCommand(["type": "seek", "positionMs": Int(positionEvent.positionTime * 1000)])
            return .success
        }
    }

    private func emitCommand(_ payload: [String: Any]) {
        guard let json = PlaybackEngine.json(payload) else { return }
        NeritiumHost.shared.emit("mediaCommand", json)
    }

    private func observeInterruptions() {
        NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            guard
                let self,
                let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                let type = AVAudioSession.InterruptionType(rawValue: raw)
            else { return }

            switch type {
            case .began:
                self.interrupted = true
                self.player.pause()
                self.status = "paused"
                self.updateNowPlaying()
                self.pushState()
            case .ended:
                let options = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                if AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume),
                   self.wantsPlay {
                    self.interrupted = false
                    self.player.playImmediately(atRate: Float(self.desiredRate))
                    self.status = "playing"
                } else {
                    self.interrupted = false
                    self.wantsPlay = false
                    self.status = "paused"
                }
                self.updateNowPlaying()
                self.pushState()
            @unknown default:
                break
            }
        }
    }

    private func observe(item: AVPlayerItem) {
        endObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            self?.handleEnded()
        }
        failObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemFailedToPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] notification in
            let error = notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
            self?.fail(error?.localizedDescription ?? "Audio playback error")
        }
    }

    private func teardownObservers() {
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
            self.endObserver = nil
        }
        if let failObserver {
            NotificationCenter.default.removeObserver(failObserver)
            self.failObserver = nil
        }
    }


    private static func number(_ value: Any?) -> Double {
        if let number = value as? NSNumber { return number.doubleValue }
        if let text = value as? String, let parsed = Double(text) { return parsed }
        return 0
    }

    private static func rounded(_ value: Double) -> Double {
        value.isFinite ? (value).rounded() : 0
    }

    private static func json(_ object: [String: Any]) -> String? {
        guard JSONSerialization.isValidJSONObject(object) else { return nil }
        guard let data = try? JSONSerialization.data(withJSONObject: object) else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
