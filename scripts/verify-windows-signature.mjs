#!/usr/bin/env node
/**
 * Checks that the Windows artifacts carry an Authenticode signature that the
 * default policy accepts. Run from the build script and from CI: an unsigned
 * installer that nobody notices is exactly how v0.9.1 shipped.
 *
 * Exit 1 when REQUIRE_WINDOWS_SIGNING=1 and a file is unsigned or the publisher
 * does not match WINDOWS_CERTIFICATE_PUBLISHER / AZURE_SIGNING_PUBLISHER.
 * Otherwise it reports and exits 0, so a local build without a certificate
 * still works.
 *
 * A self-signed certificate produces a cryptographically valid signature with
 * an untrusted chain. When WINDOWS_ALLOW_UNTRUSTED_SIGNATURE=1, that case is
 * accepted with a warning; a hash mismatch or a missing signer is still fatal.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const mandatory = process.env.REQUIRE_WINDOWS_SIGNING === "1";
const allowUntrusted = process.env.WINDOWS_ALLOW_UNTRUSTED_SIGNATURE === "1";
const expectedPublisher =
  process.env.WINDOWS_CERTIFICATE_PUBLISHER?.trim() ||
  process.env.AZURE_SIGNING_PUBLISHER?.trim();
const expectedCommonName =
  expectedPublisher?.match(/(?:^|,\s*)CN=([^,]+)/i)?.[1]?.trim() || expectedPublisher;

if (process.platform !== "win32") {
  console.log("skipping signature check: not Windows");
  process.exit(0);
}

function signtool() {
  const fromPath = ["signtool.exe", "signtool"].find((name) => {
    try {
      execFileSync(name, ["/?"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  });
  if (fromPath) return fromPath;

  const kits = "C:\\Program Files (x86)\\Windows Kits\\10\\bin";
  if (existsSync(kits)) {
    const versions = readdirSync(kits)
      .filter((name) => /^\d+\.\d+\.\d+\.\d+$/.test(name))
      .sort()
      .reverse();
    for (const version of versions) {
      const candidate = path.join(kits, version, "x64", "signtool.exe");
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function defaults() {
  const files = ["release/win-unpacked/neritium.exe"];
  const releaseDir = "release";
  if (existsSync(releaseDir)) {
    const installers = readdirSync(releaseDir)
      .filter((name) => name.endsWith(".exe") && !name.includes("__uninstaller"))
      .map((name) => path.join(releaseDir, name))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (installers.length > 0) files.push(installers[0]);
  }
  return files;
}

/**
 * signtool reports the signer subject in its failure output. A self-signed
 * certificate fails policy with CERT_E_UNTRUSTEDROOT (0x800B0109); accept only
 * that specific failure, and only when explicitly allowed. A hash mismatch or
 * an expired certificate does not contain this marker and stays fatal.
 */
function isUntrustedChainFailure(output) {
  return /not trusted by the trust provider|CERT_E_UNTRUSTEDROOT|0x800B0109/i.test(output);
}

const tool = signtool();
if (!tool) {
  console.error("error: signtool.exe not found. Install the Windows SDK signing tools.");
  process.exit(mandatory ? 1 : 0);
}

const files = process.argv.slice(2).length > 0 ? process.argv.slice(2) : defaults();
const targets = files.filter((file) => existsSync(file));
const failures = [];

for (const file of targets) {
  let output = "";
  let ok = false;
  try {
    output = execFileSync(tool, ["verify", "/pa", "/v", file], {
      encoding: "utf8",
      stdio: "pipe",
    });
    ok = true;
  } catch (error) {
    output = `${error.stdout ?? ""}${error.stderr ?? ""}`;
  }

  let subject = output.match(/Issued to:\s*(.+)/)?.[1]?.trim();
  if (!ok && allowUntrusted && subject && isUntrustedChainFailure(output)) {
    ok = true;
    console.warn(
      `warn ${file}: signature is valid but its certificate chain is not trusted`,
    );
  }

  if (ok && expectedCommonName && subject && !subject.includes(expectedCommonName)) {
    failures.push(`${file}: signed by "${subject}", expected to contain "${expectedCommonName}"`);
    continue;
  }

  console.log(`${ok ? "ok  " : "FAIL"} ${file}${subject ? ` - ${subject}` : " - unsigned"}`);
  if (!ok) {
    failures.push(`${file}: ${output.trim().split("\n").at(-1) || "signature rejected"}`);
  }
}

if (targets.length === 0) {
  console.error("error: no artifacts found to verify");
  process.exit(mandatory ? 1 : 0);
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`error: ${failure}`);
  process.exit(mandatory ? 1 : 0);
}
