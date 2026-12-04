import Foundation
import Network

/// One-shot loopback HTTP listener for the account connect flows.
///
/// The renderer runs the whole Authorization Code + PKCE flow
/// (src/platform/oauthFlow.ts); the host only has to catch the browser
/// redirect. Google/Spotify send the system browser to
/// `http://127.0.0.1:<port>/callback?...`, which lands back on this device, so
/// the tiny server here answers with a "Connected" page and hands the query
/// string to the renderer through an `oauthCallback` event.
enum OAuthLoopback {
    private static let lock = NSLock()
    private static var pending: [String: Pending] = [:]

    private static let responsePage =
        "<!doctype html><meta charset=\"utf-8\"><title>Neritium</title>" +
            "<body style=\"font:16px system-ui;padding:32px;background:#101014;color:#f4f3f8\">" +
            "<p>Connected. You can close this tab and return to Neritium.</p></body>"

    final class Pending {
        let listener: NWListener
        let requestId: String
        let path: String
        var settled = false
        init(listener: NWListener, requestId: String, path: String) {
            self.listener = listener
            self.requestId = requestId
            self.path = path
        }
    }

    static func await(requestId: String, port: UInt16, path: String, timeoutMs: Double) {
        let queue = DispatchQueue(label: "app.neritium.oauth-loopback")
        guard let nwPort = NWEndpoint.Port(rawValue: port) else {
            emit(requestId: requestId, error: "Invalid OAuth callback port.")
            return
        }
        let listener: NWListener
        do {
            listener = try NWListener(using: .tcp, on: nwPort)
        } catch {
            emit(
                requestId: requestId,
                error: "Could not start the OAuth callback listener: \(error.localizedDescription)"
            )
            return
        }
        let pending = Pending(listener: listener, requestId: requestId, path: path)
        lock.lock()
        self.pending[requestId] = pending
        lock.unlock()

        listener.newConnectionHandler = { connection in
            connection.start(queue: queue)
            receive(connection: connection, pending: pending)
        }
        listener.stateUpdateHandler = { state in
            if case .failed(let error) = state {
                settle(pending) {
                    emit(
                        requestId: requestId,
                        error: "Could not start the OAuth callback listener: \(error.localizedDescription)"
                    )
                }
            }
        }
        listener.start(queue: queue)

        let timeout = max(5.0, min(timeoutMs, 5 * 60 * 1000)) / 1000.0
        queue.asyncAfter(deadline: .now() + timeout) {
            settle(pending) {
                emit(requestId: requestId, error: "Authorization timed out.")
            }
        }
    }

    static func cancel(requestId: String) {
        lock.lock()
        let pending = self.pending.removeValue(forKey: requestId)
        lock.unlock()
        pending?.listener.cancel()
    }

    /// Finishes the flow exactly once: cancels the listener and runs `finish`.
    private static func settle(_ pending: Pending, _ finish: @escaping () -> Void) {
        lock.lock()
        let alreadySettled = pending.settled
        if !alreadySettled {
            pending.settled = true
            self.pending.removeValue(forKey: pending.requestId)
        }
        lock.unlock()
        guard !alreadySettled else { return }
        pending.listener.cancel()
        finish()
    }

    private static func isSettled(_ pending: Pending) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return pending.settled
    }

    private static func receive(connection: NWConnection, pending: Pending) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { data, _, _, _ in
            guard let data = data, let request = String(data: data, encoding: .utf8) else {
                connection.cancel()
                return
            }
            let requestLine = request.split(separator: "\r\n").first.map(String.init) ?? ""
            let target = requestLine.split(separator: " ").dropFirst().first.map(String.init) ?? ""
            let targetPath = target.split(separator: "?", maxSplits: 1).first.map(String.init) ?? ""
            let query = target.split(separator: "?", maxSplits: 1).dropFirst().joined(separator: "?")

            if targetPath == pending.path {
                respond(connection: connection, status: 200, body: responsePage)
                settle(pending) {
                    emit(requestId: pending.requestId, query: query)
                }
                return
            }
            respond(connection: connection, status: 404, body: "Not found.")
        }
    }

    private static func respond(connection: NWConnection, status: Int, body: String) {
        let reason = status == 200 ? "OK" : "Not Found"
        let payload = body.data(using: .utf8) ?? Data()
        let head = "HTTP/1.1 \(status) \(reason)\r\n" +
            "Content-Type: text/html; charset=utf-8\r\n" +
            "Content-Length: \(payload.count)\r\n" +
            "Connection: close\r\n\r\n"
        var data = head.data(using: .ascii) ?? Data()
        data.append(payload)
        connection.send(content: data, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    private static func emit(requestId: String, query: String? = nil, error: String? = nil) {
        var payload: [String: Any] = ["requestId": requestId]
        if let query = query { payload["query"] = query }
        if let error = error { payload["error"] = error }
        guard
            let data = try? JSONSerialization.data(withJSONObject: payload),
            let json = String(data: data, encoding: .utf8)
        else { return }
        NeritiumHost.shared.emit("oauthCallback", json)
    }
}
