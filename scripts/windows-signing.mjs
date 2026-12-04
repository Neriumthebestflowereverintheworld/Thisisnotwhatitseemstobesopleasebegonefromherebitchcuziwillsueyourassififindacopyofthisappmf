#!/usr/bin/env node
/**
 * Writes the electron-builder signing config for the Windows build.
 *
 * Two routes are supported:
 *   - Azure Trusted Signing via the AZURE_SIGNING_* variables (recommended).
 *   - A PKCS#12 certificate via WINDOWS_CERTIFICATE_PATH. CI decodes the
 *     WINDOWS_CERTIFICATE_BASE64 secret to that path; the password is passed
 *     separately as WIN_CSC_KEY_PASSWORD.
 *
 * Without either route the file is still written, with the package.json config
 * untouched, because electron-builder treats a `--config` file as the whole
 * configuration: anything the file omits is lost, not defaulted from
 * package.json. So the file is the complete build config, copied from
 * package.json and merged with the signing block.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.join("build", "windows-signing.json");
const baseConfig = JSON.parse(readFileSync("package.json", "utf8")).build;
const mandatory = process.env.REQUIRE_WINDOWS_SIGNING === "1";

const azure = {
  endpoint: process.env.AZURE_SIGNING_ENDPOINT?.trim(),
  codeSigningAccountName: process.env.AZURE_SIGNING_ACCOUNT?.trim(),
  certificateProfileName: process.env.AZURE_SIGNING_PROFILE?.trim(),
  publisherName: process.env.AZURE_SIGNING_PUBLISHER?.trim(),
};
const azureComplete = Object.values(azure).every(Boolean);
const azurePartial = Object.values(azure).some(Boolean) && !azureComplete;

const certificatePath = process.env.WINDOWS_CERTIFICATE_PATH?.trim();
const certificatePublisher = process.env.WINDOWS_CERTIFICATE_PUBLISHER?.trim();

function write(config) {
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(config, null, 2)}\n`);
}

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

if (azurePartial) {
  fail(
    "Azure Trusted Signing is incomplete. Set all of AZURE_SIGNING_ENDPOINT, " +
      "AZURE_SIGNING_ACCOUNT, AZURE_SIGNING_PROFILE and AZURE_SIGNING_PUBLISHER.",
  );
}

if (azureComplete && certificatePath) {
  fail("Configure either Azure Trusted Signing or WINDOWS_CERTIFICATE_PATH, not both.");
}

if (certificatePath) {
  if (!existsSync(certificatePath)) {
    fail(`WINDOWS_CERTIFICATE_PATH points at a missing file: ${certificatePath}`);
  }
  if (!/\.(?:pfx|p12)$/i.test(certificatePath)) {
    fail(`WINDOWS_CERTIFICATE_PATH must be a .pfx or .p12 file: ${certificatePath}`);
  }

  write({
    ...baseConfig,
    win: {
      ...baseConfig.win,
      signtoolOptions: {
        certificateFile: path.resolve(certificatePath),
        signingHashAlgorithms: ["sha256"],
        ...(certificatePublisher ? { publisherName: certificatePublisher } : {}),
      },
    },
  });
  console.log(
    `windows signing: PKCS#12 certificate ${path.resolve(certificatePath)}` +
      (certificatePublisher ? `, publisher ${certificatePublisher}` : ""),
  );
  process.exit(0);
}

if (azureComplete) {
  if (
    !process.env.AZURE_TENANT_ID ||
    !process.env.AZURE_CLIENT_ID ||
    !process.env.AZURE_CLIENT_SECRET
  ) {
    fail(
      "AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET are required to authenticate " +
        "Invoke-TrustedSigning.",
    );
  }

  write({
    ...baseConfig,
    win: {
      ...baseConfig.win,
      azureSignOptions: azure,
    },
  });
  console.log(`windows signing: Azure Trusted Signing, publisher ${azure.publisherName}`);
  process.exit(0);
}

write(baseConfig);
const message =
  "Windows signing is not configured (no AZURE_SIGNING_* values and no WINDOWS_CERTIFICATE_PATH). " +
  "The installer will be unsigned and Windows will show an unknown publisher.";
if (mandatory) {
  fail(message);
}
console.warn(`warning: ${message}`);
