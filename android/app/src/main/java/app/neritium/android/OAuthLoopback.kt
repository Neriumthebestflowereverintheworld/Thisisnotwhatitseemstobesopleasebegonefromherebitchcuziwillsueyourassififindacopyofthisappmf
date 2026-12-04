package app.neritium.android

import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.SocketTimeoutException
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONObject

/**
 * One-shot loopback HTTP listener for the account connect flows.
 *
 * The renderer runs the whole Authorization Code + PKCE flow
 * (src/platform/oauthFlow.ts); the host only has to catch the browser
 * redirect. Google/Spotify send the system browser to
 * `http://127.0.0.1:<port>/callback?...`, which lands back on this device, so
 * the tiny server below answers with a "Connected" page and hands the query
 * string to the renderer through an `oauthCallback` NativeEvent.
 */
object OAuthLoopback {
    private val servers = ConcurrentHashMap<String, ServerSocket>()

    private const val RESPONSE_PAGE =
        "<!doctype html><meta charset=\"utf-8\"><title>Neritium</title>" +
            "<body style=\"font:16px system-ui;padding:32px;background:#101014;color:#f4f3f8\">" +
            "<p>Connected. You can close this tab and return to Neritium.</p></body>"

    fun await(requestId: String, port: Int, path: String, timeoutMs: Long) {
        Thread {
            var server: ServerSocket? = null
            try {
                server = ServerSocket()
                server.reuseAddress = true
                server.bind(InetSocketAddress("127.0.0.1", port))
                servers[requestId] = server

                val deadline = System.currentTimeMillis() + timeoutMs.coerceIn(5_000, 5 * 60_000)
                var done = false
                while (!done && System.currentTimeMillis() < deadline) {
                    server.soTimeout = (deadline - System.currentTimeMillis()).toInt().coerceAtLeast(250)
                    val socket = server.accept()
                    socket.use { client ->
                        val reader = BufferedReader(InputStreamReader(client.getInputStream()))
                        val requestLine = reader.readLine() ?: ""
                        // Drain the headers so the response is not treated as broken.
                        while (!reader.readLine().isNullOrEmpty()) { /* headers */ }

                        val target = requestLine.split(" ").getOrNull(1) ?: ""
                        val queryAt = target.indexOf('?')
                        val requestPath = if (queryAt >= 0) target.substring(0, queryAt) else target
                        val query = if (queryAt >= 0) target.substring(queryAt + 1) else ""

                        if (requestPath != path) {
                            respond(client, 404, "Not found.")
                        } else {
                            respond(client, 200, RESPONSE_PAGE)
                            NativeEvents.emit(
                                "oauthCallback",
                                JSONObject().put("requestId", requestId).put("query", query).toString(),
                            )
                            done = true
                        }
                    }
                }
                if (!done) {
                    // Loop ended without a callback: treat as timeout.
                    NativeEvents.emit(
                        "oauthCallback",
                        JSONObject().put("requestId", requestId).put("error", "Authorization timed out.").toString(),
                    )
                }
            } catch (_: SocketTimeoutException) {
                NativeEvents.emit(
                    "oauthCallback",
                    JSONObject().put("requestId", requestId).put("error", "Authorization timed out.").toString(),
                )
            } catch (error: Exception) {
                NativeEvents.emit(
                    "oauthCallback",
                    JSONObject()
                        .put("requestId", requestId)
                        .put("error", "Could not start the OAuth callback listener: ${error.message}")
                        .toString(),
                )
            } finally {
                servers.remove(requestId)
                try {
                    server?.close()
                } catch (_: Exception) {
                }
            }
        }.start()
    }

    fun cancel(requestId: String) {
        servers.remove(requestId)?.let { server ->
            try {
                server.close()
            } catch (_: Exception) {
            }
        }
    }

    private fun respond(socket: java.net.Socket, status: Int, page: String) {
        try {
            val body = page.toByteArray(Charsets.UTF_8)
            val out: OutputStream = socket.getOutputStream()
            out.write(
                ("HTTP/1.1 $status ${if (status == 200) "OK" else "Not Found"}\r\n" +
                    "Content-Type: text/html; charset=utf-8\r\n" +
                    "Content-Length: ${body.size}\r\n" +
                    "Connection: close\r\n\r\n").toByteArray(Charsets.US_ASCII),
            )
            out.write(body)
            out.flush()
        } catch (_: Exception) {
        }
    }
}
