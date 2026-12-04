# Signing the Windows build

The NSIS installer ships unsigned unless a signing certificate is configured:
`signtool verify /pa` answers "No signature found", so Windows shows **unknown
publisher** and SmartScreen gates the download. A self-signed certificate gives
the file a real Authenticode signature, but Windows still treats the publisher
as unknown because the chain does not end at a trusted root. Only a CA-issued
certificate or Azure Trusted Signing changes what SmartScreen shows.

This is what the repo does have: the moment the credentials exist, the build
signs, and it fails loudly if it claims to sign and does not.

## What is wired up

| Piece | Behaviour |
| --- | --- |
| `scripts/windows-signing.mjs` | Writes `build/windows-signing.json` from either the `AZURE_SIGNING_*` env or `WINDOWS_CERTIFICATE_PATH`. With neither set it writes the base config, so a local build still works, and says so. |
| `electron:build:win` | Passes that file to electron-builder (`--config`) and runs the signature check afterwards. |
| `scripts/verify-windows-signature.mjs` | `signtool verify /pa /v` on `neritium.exe` and the newest installer. Reports always; **exits 1 when `REQUIRE_WINDOWS_SIGNING=1`**, also if the publisher does not match `WINDOWS_CERTIFICATE_PUBLISHER` / `AZURE_SIGNING_PUBLISHER`. A self-signed chain is accepted only when `WINDOWS_ALLOW_UNTRUSTED_SIGNATURE=1`, and it prints a warning. |
| `build-windows` job | Decodes `WINDOWS_CERTIFICATE_BASE64` (or uses Azure), sets `REQUIRE_WINDOWS_SIGNING=1`, and detects a self-signed PFX automatically. Without either route it prints a workflow warning and ships unsigned. |

## Using an existing PFX certificate

This is the route for a certificate you already hold, including the publisher
certificate used for the Store package:

1. Export the certificate as `.pfx`/`.p12` with its private key.
2. Base64-encode it without line breaks:

   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("$env:USERPROFILE\Documents\Neritium\Neritium.pfx")) | Set-Clipboard
   ```

3. Add two repository secrets:

   | Secret | Value |
   | --- | --- |
   | `WINDOWS_CERTIFICATE_BASE64` | the base64 string from step 2 |
   | `WINDOWS_CERTIFICATE_PASSWORD` | the PFX password |

4. Optionally set the repository variable `WINDOWS_CERTIFICATE_PUBLISHER` to the
exact certificate subject (`CN=…`) so the signature check also enforces the
publisher name.

CI writes the PFX to `RUNNER_TEMP`, passes the password through
`WIN_CSC_KEY_PASSWORD`, and removes the file in an `always()` step. The PFX and
password are never committed or written into the build config. If the
certificate is self-signed, the configure step sets
`WINDOWS_ALLOW_UNTRUSTED_SIGNATURE=1`: the build succeeds with a valid
signature, and the log warns that SmartScreen will still show an unknown
publisher. Configure either the PFX secrets or the Azure values, not both.

## Getting a certificate

Since June 2023 a CA-issued code-signing key must live in a FIPS 140-2 HSM, so
there is no "download a new .pfx" option. An existing PFX can be used through
the secret route above; a newly purchased CA certificate has to be reached
through the HSM or through Azure Trusted Signing. Two practical routes for a
trusted chain:

**Azure Trusted Signing** — the recommended route for a trusted chain. Windows-only signing
service from Microsoft, around $10 a month, no hardware token, runs headlessly in
CI. It is OV-equivalent, which means SmartScreen reputation accrues from zero:
the warning fades over the first days or weeks of downloads rather than
disappearing on the first signed release. Setup:

1. An Azure subscription with an Entra tenant.
2. Create a **Trusted Signing account** and, inside it, an **identity validation**
   (organisation or individual — Microsoft now accepts individuals). This is the
   slow part: it is an identity check, typically a few business days.
3. Create a **certificate profile** of type *Public Trust* in that account.
4. Copy four values:

   | Repo setting | Where it comes from |
   | --- | --- |
   | `AZURE_SIGNING_ENDPOINT` | account overview, e.g. `https://weu.codesigning.azure.net` |
   | `AZURE_SIGNING_ACCOUNT` | Trusted Signing account name |
   | `AZURE_SIGNING_PROFILE` | certificate profile name |
   | `AZURE_SIGNING_PUBLISHER` | the certificate's subject CN, exactly |

5. Create a service principal for CI, give it the **Trusted Signing Certificate
   Profile Signer** role on the account, and store three secrets:
   `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`.

The first signed build then prints `ok release/win-unpacked/neritium.exe — CN=…`
in the workflow log, and `signtool verify /pa /v` on the downloaded installer
returns "Successfully verified".

**EV certificate through a cloud HSM** (DigiCert KeyLocker, SSL.com eSigner and
so on) — EV gets SmartScreen reputation immediately, which Trusted Signing does
not. It costs several times more and needs the HSM client in the build, so it
means replacing `azureSignOptions` with a custom `win.sign` hook. Worth it only
if the warning has to be gone on day one.

## Microsoft Store packages

A Store submission goes through the MSIX route, and that route does not need a
purchased certificate: the Store replaces the signature during certification.
It does require a SHA-256 signature on upload, which is what this produces:

```sh
STORE_IDENTITY_NAME=... STORE_PUBLISHER="CN=<guid>" STORE_APPLICATION_ID=... \
  pnpm electron:build:appx
```

The three values are on the Partner Center product identity page.
`scripts/windows-store-package.mjs` turns them into `build/windows-store.json`
and, the first time a publisher is used, creates a self-signed code-signing
certificate in `build/store-signing/` whose subject is exactly that publisher.
electron-builder then signs the `.appx` — and the executable inside it — with
SHA-256, timestamped. Those files are local and gitignored; regenerating the
certificate later is harmless because the Store re-signs anyway.

`Get-AuthenticodeSignature` reports an untrusted root for the uploaded package.
That is expected: the chain only becomes Microsoft's after certification.

## What it does not fix

- **macOS** is in the same position: no `identity`, no notarisation, so Gatekeeper
  refuses the `.dmg` on another Mac until the user right-clicks Open. An Apple
  Developer Program membership ($99/year) plus `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`
  and `APPLE_TEAM_ID` would cover it, and electron-builder handles the rest.
- **Android** already signs with the release keystore when the
  `ANDROID_KEYSTORE_*` secrets are present.
