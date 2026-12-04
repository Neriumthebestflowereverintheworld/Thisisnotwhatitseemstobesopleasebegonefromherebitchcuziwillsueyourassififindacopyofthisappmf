#!/usr/bin/env node
// Local release agent — replaces the GitHub Actions release pipeline.
//
// Watches the private source repository for new commits on master, and for
// each new commit: builds the Windows installer in a throwaway worktree,
// signs it with the store certificate, publishes it to the public releases
// repository as v<version>, and updates latest.json + SHA256SUMS.txt there.
//
// Detection needs no token (`git ls-remote` works with the stored git
// credentials). Publishing needs a token that can read/write the releases
// repository, resolved in this order:
//   1. RELEASES_GITHUB_TOKEN environment variable
//   2. build/agent/github-token.txt (first line, gitignored)
//   3. the credential the local git already stores for github.com
//
// Usage:
//   node scripts/build-agent.mjs --once            scan + build if there is a new commit, then exit
//   node scripts/build-agent.mjs                   poll every 60s (default)
//   node scripts/build-agent.mjs --interval 120    poll every 120s
//   node scripts/build-agent.mjs --serve 51390     also expose a tiny HTTP API:
//     POST /build   → run a scan/build cycle now
//     GET  /status  → agent state as JSON

import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const AGENT_DIR = path.join(REPO_ROOT, "build", "agent");
const STATE_PATH = path.join(AGENT_DIR, "state.json");
const TOKEN_FILE = path.join(AGENT_DIR, "github-token.txt");

const RELEASES_REPO = "Neritium/neritium-releases";
const SOURCE_REPO = "Neritium/neritium";
const BRANCH = "master";
const DEFAULT_INTERVAL_S = 60;

const args = process.argv.slice(2);
const once = args.includes("--once");
const intervalIdx = args.indexOf("--interval");
const intervalS = intervalIdx >= 0 ? Number(args[intervalIdx + 1]) || DEFAULT_INTERVAL_S : DEFAULT_INTERVAL_S;
const serveIdx = args.indexOf("--serve");
const servePort = serveIdx >= 0 ? Number(args[serveIdx + 1]) || 51390 : null;

const state = loadJson(STATE_PATH, { lastBuiltSha: null, lastBuiltVersion: null, lastError: null, lastRun: null });

function loadJson(file, fallback) {
  try {
    return { ...fallback, ...JSON.parse(readFileSync(file, "utf8")) };
  } catch {
    return { ...fallback };
  }
}

function saveState() {
  mkdirSync(AGENT_DIR, { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

const PNPM = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function run(cmd, args, opts = {}) {
  // .cmd shims (pnpm on Windows) cannot be execFile'd directly — go through cmd.
  if (process.platform === "win32" && cmd.endsWith(".cmd")) {
    return run("cmd.exe", ["/c", cmd, ...args], opts);
  }
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd: REPO_ROOT, windowsHide: true, ...opts }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`${cmd} ${args.join(" ")} failed: ${String(stderr || stdout || error.message).slice(-800)}`));
      } else {
        resolve(String(stdout));
      }
    });
  });
}

/** Resolve a token that can publish to the releases repository. */
async function resolveToken() {
  if (process.env.RELEASES_GITHUB_TOKEN) return process.env.RELEASES_GITHUB_TOKEN.trim();
  if (existsSync(TOKEN_FILE)) {
    const fromFile = readFileSync(TOKEN_FILE, "utf8").split(/\r?\n/)[0]?.trim();
    if (fromFile) return fromFile;
  }
  // Fall back to the credential git already stores for github.com (GCM often
  // keeps a PAT/OAuth token that works for the API too).
  try {
    const out = await new Promise((resolve, reject) => {
      const child = spawn("git", ["credential", "fill"], { cwd: REPO_ROOT, windowsHide: true });
      let stdout = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stdin.write("protocol=https\nhost=github.com\n\n");
      child.stdin.end();
      child.on("close", (code) => (code === 0 ? resolve(stdout) : reject(new Error(`credential fill exited ${code}`))));
      child.on("error", reject);
    });
    const password = /^password=(.+)$/m.exec(out)?.[1]?.trim();
    if (password && /^(ghp_|gho_|github_pat_)/.test(password)) return password;
  } catch {
    // no stored credential
  }
  return null;
}

function authHeaders(token) {
  return {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "content-type": "application/json",
    "user-agent": "neritium-build-agent",
  };
}

async function github(token, method, url, body, contentType) {
  const response = await fetch(url, {
    method,
    headers: {
      ...authHeaders(token),
      ...(contentType ? { "content-type": contentType } : {}),
    },
    body: body === undefined ? undefined : contentType ? body : JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`GitHub ${method} ${url} → ${response.status}: ${text.slice(-400)}`);
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

/** Current commit of the source repo's master, via plain git (no API token). */
async function remoteHead() {
  const out = await run("git", ["ls-remote", `https://github.com/${SOURCE_REPO}.git`, `refs/heads/${BRANCH}`]);
  return out.split(/\s+/)[0] || null;
}

/** Published version on the releases repository, or null when nothing yet. */
async function publishedVersion(token) {
  try {
    const manifest = await github(token, "GET", `https://raw.githubusercontent.com/${RELEASES_REPO}/main/latest.json`);
    return manifest?.version ?? null;
  } catch {
    return null;
  }
}

async function buildInstaller(sha, version, log) {
  const worktree = await mkdtemp(path.join(tmpdir(), "neritium-build-"));
  log(`worktree ${worktree}`);
  try {
    await run("git", ["worktree", "add", "--detach", worktree, sha]);
    // Signing material is gitignored, so the worktree has none of it.
    mkdirSync(path.join(worktree, "build", "store-signing"), { recursive: true });
    cpSync(path.join(REPO_ROOT, "build", "windows-store.json"), path.join(worktree, "build", "windows-store.json"), { force: true });
    cpSync(path.join(REPO_ROOT, "build", "store-signing"), path.join(worktree, "build", "store-signing"), { recursive: true, force: true });

    log("installing dependencies…");
    await run(PNPM, ["install", "--frozen-lockfile"], { cwd: worktree });
    log("building renderer…");
    await run(PNPM, ["build"], { cwd: worktree });
    log("packaging windows installer…");
    await run(PNPM, ["electron:build:win"], { cwd: worktree });

    const built = path.join(worktree, "release", `Neritium-Setup-${version}.exe`);
    if (!existsSync(built)) throw new Error(`packaging did not produce ${built}`);
    // electron-builder signs only when its config carries a certificate; when
    // signing failed it still writes an unsigned exe — stamp it explicitly.
    const signtool = "C:/Program Files (x86)/Windows Kits/10/bin/10.0.26100.0/x64/signtool.exe";
    if (existsSync(signtool)) {
      const pfx = path.join(worktree, "build", "store-signing", "neritium-store.pfx");
      const password = readFileSync(path.join(worktree, "build", "store-signing", "password.txt"), "utf8").trim();
      log("signing…");
      await new Promise((resolve, reject) => {
        const child = spawn(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            `& '${signtool}' sign /fd sha256 /td sha256 /tr http://timestamp.digicert.com /f '${pfx}' /p '${password}' '${built}'; exit 0`,
          ],
          { windowsHide: true },
        );
        let out = "";
        child.stdout.on("data", (c) => (out += c));
        child.on("close", () => (out.includes("Successfully signed") ? resolve() : reject(new Error(out.slice(-400)))));
      });
    }

    const bytes = await readFile(built);
    return { file: built, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  } finally {
    try {
      await run("git", ["worktree", "remove", "--force", worktree]);
      rmSync(worktree, { recursive: true, force: true });
    } catch {
      // worktree cleanup is best-effort
    }
  }
}

async function publishRelease(token, version, artifact, commitMessage, log) {
  const tag = `v${version}`;
  log(`publishing ${tag} to ${RELEASES_REPO}…`);
  const release = await github(token, "POST", `https://api.github.com/repos/${RELEASES_REPO}/releases`, {
    tag_name: tag,
    target_commitish: "main",
    name: tag,
    body: `${version}\n\n${commitMessage}`,
  });
  const upload = await fetch(
    `https://uploads.github.com/repos/${RELEASES_REPO}/releases/${release.id}/assets?name=Neritium-Setup-${version}.exe`,
    { method: "POST", headers: { ...authHeaders(token), "content-type": "application/octet-stream" }, body: artifact.bytes },
  );
  if (!upload.ok) throw new Error(`asset upload → ${upload.status}: ${(await upload.text()).slice(-300)}`);

  // Checksums + refreshed manifest go through git so no API storage is used.
  log("updating latest.json via git…");
  const clone = await mkdtemp(path.join(tmpdir(), "neritium-releases-"));
  try {
    await run("git", ["clone", "--depth", "1", `https://github.com/${RELEASES_REPO}.git`, clone]);
    let manifest = {};
    try {
      manifest = JSON.parse(await readFile(path.join(clone, "latest.json"), "utf8"));
    } catch {
      manifest = {};
    }
    manifest.version = version;
    manifest.pub_date = new Date().toISOString();
    manifest.notes = `${version}\n\n${commitMessage}`;
    manifest.assets = {
      ...(manifest.assets ?? {}),
      "windows-x64": {
        url: `https://github.com/${RELEASES_REPO}/releases/download/${tag}/Neritium-Setup-${version}.exe`,
        sha256: artifact.sha256,
        size: artifact.bytes.length,
      },
    };
    await writeFile(path.join(clone, "latest.json"), JSON.stringify(manifest, null, 2) + "\n");
    const sums = Object.entries(manifest.assets)
      .map(([key, asset]) => `${asset.sha256}  ${key}`)
      .join("\n");
    await writeFile(path.join(clone, "SHA256SUMS.txt"), sums + "\n");
    await run("git", ["-C", clone, "add", "latest.json", "SHA256SUMS.txt"]);
    await run("git", ["-C", clone, "-c", "user.name=neritium-build-agent", "-c", "user.email=agent@neritium.local", "commit", "-m", `release ${tag}`]);
    await run("git", ["-C", clone, "push", "origin", "HEAD:main"]);
  } finally {
    rmSync(clone, { recursive: true, force: true });
  }
}

async function commitMessageFor(sha) {
  try {
    const out = await run("git", ["log", "-1", "--format=%s", sha]);
    return out.trim();
  } catch {
    return "";
  }
}

async function buildCycle(log) {
  state.lastRun = { at: new Date().toISOString(), ok: false };
  const token = await resolveToken();
  if (!token) {
    throw new Error(
      "No publish token. Put a token with Contents: read/write on Neritium/neritium-releases in build/agent/github-token.txt (or set RELEASES_GITHUB_TOKEN).",
    );
  }
  const sha = await remoteHead();
  if (!sha) throw new Error(`could not read the head of ${SOURCE_REPO}:${BRANCH}`);
  if (state.lastBuiltSha === sha) {
    log(`up to date (${sha.slice(0, 9)})`);
    state.lastRun.ok = true;
    saveState();
    return;
  }

  // Version comes from the source tree's package.json at that commit.
  await run("git", ["fetch", "origin", BRANCH]);
  const version = JSON.parse(await run("git", ["show", `${sha}:package.json`])).version;
  const published = await publishedVersion(token);
  if (published && version <= published) {
    throw new Error(`refusing to publish ${version}: ${published} is already advertised in latest.json — bump package.json first`);
  }

  log(`new commit ${sha.slice(0, 9)} (v${version}, was ${state.lastBuiltSha?.slice(0, 9) ?? "none"})`);
  const message = (await commitMessageFor(sha)).slice(0, 200);
  // An artifact from a previous run for this exact commit is reused, so a
  // publishing failure does not pay for a full rebuild on retry.
  const cachePath = path.join(AGENT_DIR, "artifacts", `Neritium-Setup-${version}-${sha.slice(0, 9)}.exe`);
  let artifact;
  if (existsSync(cachePath)) {
    const bytes = await readFile(cachePath);
    artifact = { file: cachePath, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
    log(`reusing cached artifact ${path.basename(cachePath)}`);
  } else {
    artifact = await buildInstaller(sha, version, log);
    mkdirSync(path.dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, artifact.bytes);
  }
  await publishRelease(token, version, artifact, message, log);

  state.lastBuiltSha = sha;
  state.lastBuiltVersion = version;
  state.lastRun = { at: new Date().toISOString(), ok: true, version };
  state.lastError = null;
  saveState();
  log(`done — v${version} is live`);
}

const log = (message) => console.log(`[agent] ${new Date().toLocaleTimeString()} ${message}`);

let running = false;
async function guardedCycle() {
  if (running) return "busy";
  running = true;
  try {
    await buildCycle(log);
    return "ok";
  } catch (error) {
    state.lastError = String(error instanceof Error ? error.message : error);
    state.lastRun = { at: new Date().toISOString(), ok: false };
    saveState();
    log(`cycle failed: ${state.lastError}`);
    return "error";
  } finally {
    running = false;
  }
}

if (servePort !== null) {
  createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/build") {
      const result = await guardedCycle();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ result, state }));
    } else if (req.method === "GET" && req.url === "/status") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(state, null, 2));
    } else {
      res.writeHead(404).end();
    }
  }).listen(servePort, "127.0.0.1", () => {
    log(`http api on http://127.0.0.1:${servePort} (POST /build, GET /status)`);
  });
}

log(`watching ${SOURCE_REPO}:${BRANCH} — publishing to ${RELEASES_REPO}`);
if (once) {
  const result = await guardedCycle();
  process.exitCode = result === "ok" ? 0 : 1;
} else {
  await guardedCycle();
  setInterval(guardedCycle, intervalS * 1000);
}
