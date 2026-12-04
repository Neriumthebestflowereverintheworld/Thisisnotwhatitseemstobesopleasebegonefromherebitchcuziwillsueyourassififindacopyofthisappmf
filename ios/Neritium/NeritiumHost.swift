import Foundation
import UIKit
import UserNotifications
import WebKit

final class NeritiumHost {
    static let shared = NeritiumHost()

    weak var webView: WKWebView?
    weak var controller: UIViewController?
    private(set) var lightBars = false

    private var pendingURL: URL?
    private var insetsJSON = "{\"top\":0,\"bottom\":0,\"left\":0,\"right\":0,\"scale\":1}"
    private var statsJSON = "{}"
    private var localStorageBytes: Double = 0
    private var indexedDbBytes: Double = 0
    private var ready = false

    private init() {}


    func attach(webView: WKWebView, controller: UIViewController) {
        self.webView = webView
        self.controller = controller
        self.ready = true
        refreshStats()
        if let url = pendingURL {
            pendingURL = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
                self?.handleIncoming(url: url)
            }
        }
    }

    func didFinishNavigation() {
        refreshStats()
        if let controller {
            updateInsets(for: controller.view)
        }
    }


    func emit(_ type: String, _ payload: String) {
        DispatchQueue.main.async { [weak self] in
            guard let webView = self?.webView else { return }
            let script = "window.__neritiumAndroidEmit?.(\(NeritiumHost.jsQuote(type)),\(NeritiumHost.jsQuote(payload)));"
            webView.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    func push(_ key: String, _ json: String) {
        DispatchQueue.main.async { [weak self] in
            guard let webView = self?.webView else { return }
            let script = "window.__neritiumNativeSet?.(\(NeritiumHost.jsQuote(key)),\(NeritiumHost.jsQuote(json)));"
            webView.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    static func jsQuote(_ value: String) -> String {
        var escaped = value
        escaped = escaped.replacingOccurrences(of: "\\", with: "\\\\")
        escaped = escaped.replacingOccurrences(of: "\"", with: "\\\"")
        escaped = escaped.replacingOccurrences(of: "\n", with: "\\n")
        escaped = escaped.replacingOccurrences(of: "\r", with: "\\r")
        escaped = escaped.replacingOccurrences(of: "\u{2028}", with: "\\u2028")
        escaped = escaped.replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        return "\"\(escaped)\""
    }


    func updateInsets(for view: UIView) {
        guard ready else { return }
        let windowInsets = view.window?.safeAreaInsets ?? .zero
        let insets = windowInsets == .zero ? view.safeAreaInsets : windowInsets
        let top = Int(insets.top.rounded())
        let bottom = Int(insets.bottom.rounded())
        let left = Int(insets.left.rounded())
        let right = Int(insets.right.rounded())
        let json = "{\"top\":\(top),\"bottom\":\(bottom),\"left\":\(left),\"right\":\(right),\"scale\":1}"
        guard json != insetsJSON else { return }
        insetsJSON = json
        push("insets", json)
        emit("insets", json)
    }

    func setLightBars(_ light: Bool) {
        lightBars = light
        controller?.setNeedsStatusBarAppearanceUpdate()
    }


    func reportStorage(localStorage: Double, indexedDb: Double) {
        localStorageBytes = max(0, localStorage)
        indexedDbBytes = max(0, indexedDb)
    }

    func refreshStats() {
        let audioCache = FileManager.default
            .urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("audio_cache", isDirectory: true)
        let http = HttpProxy.diskUsage
        let audio = HttpProxy.directorySize(audioCache)
        let local = Int64(max(0, localStorageBytes))
        let indexed = Int64(max(0, indexedDbBytes))
        let total = http + audio + local + indexed

        let stats: [String: Any] = [
            "cacheSize": total,
            "httpCacheSize": http,
            "codeCacheSize": 0,
            "serviceWorkerSize": 0,
            "indexedDbSize": indexed,
            "localStorageSize": local,
            "blobStorageSize": 0,
            "audioCacheSize": audio,
            "cachePath": audioCache.path,
        ]
        guard
            JSONSerialization.isValidJSONObject(stats),
            let data = try? JSONSerialization.data(withJSONObject: stats),
            let json = String(data: data, encoding: .utf8)
        else { return }

        statsJSON = json
        push("stats", json)
    }

    func cacheStatsJSON() -> String {
        refreshStats()
        return statsJSON
    }


    func openExternal(_ raw: String) {
        guard let url = URL(string: raw), let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http" else { return }
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
    }

    func share(text: String) {
        DispatchQueue.main.async { [weak self] in
            guard let controller = self?.topViewController() else { return }
            let activity = UIActivityViewController(activityItems: [text], applicationActivities: nil)
            activity.popoverPresentationController?.sourceView = controller.view
            controller.present(activity, animated: true)
        }
    }

    func copy(text: String) {
        UIPasteboard.general.string = text
    }

    func openSettings() {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
    }

    func openDownloads() {
        DispatchQueue.main.async {
            guard let url = URL(string: "shareddocuments://") else {
                self.openSettings()
                return
            }
            UIApplication.shared.open(url, options: [:]) { opened in
                if !opened { self.openSettings() }
            }
        }
    }

    func setKeepScreenOn(_ on: Bool) {
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = on
        }
    }

    func requestNotifications() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    func clearHttpCaches() {
        HttpProxy.clearCache()
        let types: Set<String> = [
            WKWebsiteDataTypeDiskCache,
            WKWebsiteDataTypeMemoryCache,
            WKWebsiteDataTypeFetchCache,
            WKWebsiteDataTypeOfflineWebApplicationCache,
        ]
        WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast) { [weak self] in
            self?.refreshStats()
        }
    }


    func handleIncoming(url: URL) {
        // neritium:// plus the pre-rebrand liner:// links still flowing from the
        // share redirector and support emails
        guard ["neritium", "liner"].contains(url.scheme?.lowercased() ?? "") else { return }
        guard ready else {
            pendingURL = url
            return
        }

        let components = url.pathComponents.filter { $0 != "/" && !$0.isEmpty }
        var type = url.host?.lowercased() ?? ""
        var identifier = components.first ?? ""

        if type.isEmpty, components.count >= 2 {
            type = components[0].lowercased()
            identifier = components[1]
        } else if !components.isEmpty, identifier.isEmpty {
            identifier = components[0]
        }

        let allowed = ["track", "album", "playlist", "artist"]
        guard allowed.contains(type), !identifier.isEmpty else { return }

        let payload: [String: Any] = ["type": type, "id": identifier]
        guard
            JSONSerialization.isValidJSONObject(payload),
            let data = try? JSONSerialization.data(withJSONObject: payload),
            let json = String(data: data, encoding: .utf8)
        else { return }
        emit("deeplink", json)
    }

    // MARK: Voice assistants (Siri)

    /// Activity identifier declared in NSUserActivityTypes (ios/project.yml);
    /// Siri Suggestions and App Shortcuts use it to offer "play on Neritium".
    static let assistantActivityType = "app.neritium.assistant.play"

    /** Search-and-play payload through the same deeplink channel the renderer
     *  already consumes (DeeplinkHandler "search" case). */
    func handleAssistantQuery(_ query: String) {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let payload: [String: Any] = ["type": "search", "id": trimmed]
        guard
            JSONSerialization.isValidJSONObject(payload),
            let data = try? JSONSerialization.data(withJSONObject: payload),
            let json = String(data: data, encoding: .utf8)
        else { return }
        emit("deeplink", json)
    }

    /** Donates the "play on Neritium" activity so Siri learns the app. Called
     *  from PlaybackEngine.load with the current track as the query. */
    func donateAssistantActivity(query: String?) {
        let activity = NSUserActivity(activityType: NeritiumHost.assistantActivityType)
        activity.title = "Play music on Neritium"
        // suggestedInvocationPhrase was removed from the SDK in iOS 18;
        // the activity title still donates the phrase to Siri.
        activity.isEligibleForSearch = true
        activity.isEligibleForPrediction = true
        if let query, !query.isEmpty {
            activity.userInfo = ["query": query]
        }
        activity.becomeCurrent()
    }

    /// Called by the AppDelegate for Siri/Spotlight continuation; returns true
    /// when the activity was ours and was routed to the renderer.
    func continueUserActivity(_ activity: NSUserActivity) -> Bool {
        guard activity.activityType == NeritiumHost.assistantActivityType else { return false }
        if let query = activity.userInfo?["query"] as? String {
            handleAssistantQuery(query)
        }
        return true
    }


    private func topViewController() -> UIViewController? {
        var current = controller
        while let presented = current?.presentedViewController {
            current = presented
        }
        return current
    }

    func flushState() {
        _ = PlaybackEngine.shared.stateJSON()
    }
}
