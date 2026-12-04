/**
 * The embedded-app page Discord loads inside an Activity iframe. Handshakes
 * with the embedded SDK, then shows the user's identity, the announcement
 * feed and app links. Renders usefully even when the handshake fails.
 */

export const ACTIVITY_CSP = [
  "default-src 'self'",
  "script-src 'self' https://esm.sh https://*.esm.sh 'unsafe-inline'",
  "connect-src 'self' https://esm.sh https://*.esm.sh https://discord.com https://*.discord.com https://discordapp.com https://api.neritium.xyz",
  "img-src 'self' data: https://cdn.discordapp.com https://*.discordapp.com",
  "style-src 'self' 'unsafe-inline'",
  "frame-ancestors 'self' https://discord.com https://*.discord.com https://discordapp.com https://*.discordapp.com",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

/** API the page exchanges the OAuth code with; override for self-hosted backends. */
const DEFAULT_API_BASE = "https://api.neritium.xyz";
const CLIENT_ID = "1462731846218416179";

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Neritium</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 16px; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    background: #101010; color: #f5f5f5; min-height: 100vh;
    display: flex; flex-direction: column; gap: 12px;
  }
  header { display: flex; align-items: center; gap: 10px; }
  h1 { font-size: 18px; margin: 0; letter-spacing: 0.2px; }
  .badge { font-size: 11px; color: #a0a0a0; }
  .user { display: none; align-items: center; gap: 10px; background: #1a1a1a; border: 1px solid #2b2b2b; border-radius: 12px; padding: 10px 14px; }
  .user img { width: 36px; height: 36px; border-radius: 50%; }
  .user b { font-size: 14px; }
  .user span { display: block; font-size: 11px; color: #a0a0a0; }
  .ann { background: #1a1a1a; border: 1px solid #2b2b2b; border-radius: 12px; padding: 12px 14px; }
  .ann h2 { margin: 0 0 6px; font-size: 13px; color: #f5f5f5; }
  .ann p { margin: 0; font-size: 13px; color: #c9c9c9; line-height: 1.45; white-space: pre-wrap; }
  .ann small { color: #8a8a8a; font-size: 10px; display: block; margin-top: 6px; }
  .actions { display: flex; gap: 8px; margin-top: auto; padding-top: 8px; }
  a.btn {
    flex: 1; text-align: center; text-decoration: none; font-weight: 600; font-size: 13px;
    padding: 10px 14px; border-radius: 10px; background: #8f79ff; color: #101010;
  }
  a.btn.secondary { background: #212121; color: #f5f5f5; border: 1px solid #2b2b2b; }
  #status { font-size: 11px; color: #8a8a8a; }
</style>
</head>
<body>
  <header>
    <h1>Neritium</h1>
    <span class="badge" id="state">connecting…</span>
  </header>
  <div class="user" id="user">
    <img id="avatar" alt="">
    <div><b id="username"></b><span id="tagline">Discord user</span></div>
  </div>
  <div id="feed"></div>
  <div class="actions">
    <a class="btn" href="https://neritium-releases.fwzzy.workers.dev" target="_blank" rel="noopener">Get the app</a>
    <a class="btn secondary" href="https://discord.gg/pBw4DZF8ku" target="_blank" rel="noopener">Server</a>
  </div>
  <span id="status"></span>

<script type="module">
  const status = (text) => { document.getElementById("state").textContent = text; };
  const statusDetail = (text) => { document.getElementById("status").textContent = text; };

  async function loadFeed() {
    try {
      // Same origin as this page (the bot worker serves it), so a relative
      // path works no matter where the bot is hosted.
      const res = await fetch("/announcements");
      const { announcements } = await res.json();
      const feed = document.getElementById("feed");
      feed.innerHTML = "";
      for (const a of (announcements ?? []).slice(0, 5)) {
        const el = document.createElement("div");
        el.className = "ann";
        const when = new Date(a.createdAt).toLocaleDateString();
        el.innerHTML = "<h2></h2><p></p><small></small>";
        el.querySelector("h2").textContent = a.title || "Announcement";
        el.querySelector("p").textContent = a.body || "";
        el.querySelector("small").textContent = (a.author ? a.author + " · " : "") + when;
        feed.appendChild(el);
      }
    } catch (err) { statusDetail("feed unavailable: " + err.message); }
  }

  function showUser(user) {
    const el = document.getElementById("user");
    el.style.display = "flex";
    document.getElementById("username").textContent = user.global_name || user.username || "someone";
    document.getElementById("tagline").textContent = "@" + (user.username ?? "unknown");
    const id = user.id ?? "";
    const avatar = user.avatar
      ? "https://cdn.discordapp.com/avatars/" + id + "/" + user.avatar + ".png?size=64"
      : "https://cdn.discordapp.com/embed/avatars/0.png";
    document.getElementById("avatar").src = avatar;
  }

  async function handshake() {
    // The embedded SDK needs the Discord client context; outside Discord it
    // can't handshake, and the page still works as a plain web page.
    if (!window.location.href.includes("discord")) {
      status("outside Discord");
      await loadFeed();
      return;
    }
    const { EmbeddedSDK } = await import("https://esm.sh/@discord/embedded-app-sdk@1");
    const discordSdk = new EmbeddedSDK();
    status("authorizing…");
    const { code } = await discordSdk.commands.authorize({
      client_id: "${CLIENT_ID}",
      response_type: "code",
      state: Math.random().toString(36).slice(2),
      prompt: "none",
      scope: ["identify"],
      integration_type: 2,
    });
    const res = await fetch("\${tokenUrl}", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) throw new Error("token exchange failed (" + res.status + ")");
    const token = await res.json();
    status("authenticating…");
    const auth = await discordSdk.commands.authenticate({ access_token: token.access_token, client_id: "${CLIENT_ID}" });
    showUser(auth.user);
    status("connected");
    await loadFeed();
  }

  handshake().catch((err) => {
    status("unauthorized");
    statusDetail(err?.message ?? String(err));
    loadFeed();
  });
</script>
</body>
</html>`;

export function activityPage(apiBase: string = DEFAULT_API_BASE): Response {
  const tokenUrl = `${apiBase.replace(/\/+$/, "")}/v1/discord/activity-token`;
  // The API host moves with the deployment; swap it into connect-src.
  const csp = ACTIVITY_CSP.replace(DEFAULT_API_BASE, tokenUrl.replace(/\/v1.*$/, ""));
  return new Response(PAGE.replace("${tokenUrl}", tokenUrl), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": csp,
      "cache-control": "no-store",
    },
  });
}
