#!/usr/bin/env node
/**
 * Writes the electron-builder config for a Microsoft Store package (.appx).
 *
 * Two things have to be right before Partner Center accepts an upload:
 *
 * - The manifest identity must match the one Partner Center assigned, and its
 *   Publisher must match the signing certificate exactly.
 * - The package must carry a signature made with SHA-256 or stronger. The Store
 *   rejects SHA-1 signatures.
 *
 * The Store re-signs the package with a Microsoft certificate during
 * certification, so the upload does not need a purchased certificate: a
 * throwaway self-signed one with the Partner Center publisher as its subject is
 * enough. This script creates that certificate (once per publisher) in
 * build/store-signing and points electron-builder at it, which signs the .appx
 * with SHA-256.
 *
 * The generated file is the complete build config because electron-builder treats
 * a `--config` file as a replacement for package.json's build block.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const out = path.join("build", "windows-store.json");
const required = {
  publisher: "STORE_PUBLISHER",
  identityName: "STORE_IDENTITY_NAME",
  applicationId: "STORE_APPLICATION_ID",
};

const missing = Object.entries(required)
  .filter(([, env]) => !process.env[env]?.trim())
  .map(([, env]) => env);

if (missing.length > 0) {
  console.error(`error: Microsoft Store packaging needs ${missing.join(", ")}.`);
  console.error(
    "Copy them from Partner Center: Product identity -> Package/Identity/Name, " +
      "Package/Identity/Publisher, and the application id from the app manifest.",
  );
  process.exit(1);
}

const publisher = process.env.STORE_PUBLISHER.trim();
if (!publisher.startsWith("CN=")) {
  console.error(
    `error: STORE_PUBLISHER must be the full publisher string from Partner Center, ` +
      `for example CN=00000000-0000-0000-0000-000000000000 (got "${publisher}").`,
  );
  process.exit(1);
}

const signingDir = path.join("build", "store-signing");
const pfxPath = path.resolve(signingDir, "neritium-store.pfx");
const passwordPath = path.join(signingDir, "password.txt");
const publisherPath = path.join(signingDir, "publisher.txt");

function signingCertificate() {
  if (
    existsSync(pfxPath) &&
    existsSync(passwordPath) &&
    existsSync(publisherPath) &&
    readFileSync(publisherPath, "utf8").trim() === publisher
  ) {
    return { file: pfxPath, password: readFileSync(passwordPath, "utf8").trim() };
  }

  if (process.platform !== "win32") {
    console.error(
      "error: creating the Store signing certificate needs Windows " +
        "(New-SelfSignedCertificate). Build the .appx on Windows.",
    );
    process.exit(1);
  }

  mkdirSync(signingDir, { recursive: true });
  rmSync(pfxPath, { force: true });

  const password = randomBytes(24).toString("base64url");
  const scriptPath = path.join(signingDir, "create-certificate.ps1");
  writeFileSync(
    scriptPath,
    `param(
  [Parameter(Mandatory = $true)][string]$Subject,
  [Parameter(Mandatory = $true)][string]$PfxPath,
  [Parameter(Mandatory = $true)][string]$Password
)
$ErrorActionPreference = "Stop"
$secure = ConvertTo-SecureString -String $Password -AsPlainText -Force
$cert = New-SelfSignedCertificate \`
  -Type CodeSigningCert \`
  -Subject $Subject \`
  -KeyAlgorithm RSA \`
  -KeyLength 2048 \`
  -HashAlgorithm SHA256 \`
  -CertStoreLocation "Cert:\\CurrentUser\\My" \`
  -NotAfter (Get-Date).AddYears(3) \`
  -KeyExportPolicy Exportable
try {
  Export-PfxCertificate -Cert $cert -FilePath $PfxPath -Password $secure | Out-Null
}
finally {
  Remove-Item -LiteralPath ("Cert:\\CurrentUser\\My\\" + $cert.Thumbprint) -Force -ErrorAction SilentlyContinue
}
`,
  );

  try {
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptPath,
        "-Subject",
        publisher,
        "-PfxPath",
        pfxPath,
        "-Password",
        password,
      ],
      { stdio: "inherit" },
    );
  } finally {
    rmSync(scriptPath, { force: true });
  }

  if (!existsSync(pfxPath)) {
    console.error("error: could not create the Store signing certificate.");
    process.exit(1);
  }

  writeFileSync(passwordPath, `${password}\n`);
  writeFileSync(publisherPath, `${publisher}\n`);
  return { file: pfxPath, password };
}

const certificate = signingCertificate();
const base = JSON.parse(readFileSync("package.json", "utf8")).build;

mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(
  out,
  `${JSON.stringify(
    {
      ...base,
      win: {
        ...base.win,
        target: ["appx"],
        // No Azure/CA certificate here: the Store replaces the signature during
        // certification. This certificate only has to be SHA-256 and match the
        // publisher identity above.
        azureSignOptions: null,
        signtoolOptions: {
          certificateFile: certificate.file,
          certificatePassword: certificate.password,
          signingHashAlgorithms: ["sha256"],
        },
      },
      appx: {
        identityName: process.env.STORE_IDENTITY_NAME,
        publisher,
        publisherDisplayName: process.env.STORE_PUBLISHER_DISPLAY_NAME || "Neritium",
        applicationId: process.env.STORE_APPLICATION_ID,
        displayName: "Neritium",
        backgroundColor: "#0D0D10",
        languages: ["en-US"],
      },
    },
    null,
    2,
  )}\n`,
);
console.log(
  `store package: ${process.env.STORE_IDENTITY_NAME} (${publisher}), ` +
    "signed with a local SHA-256 certificate",
);
