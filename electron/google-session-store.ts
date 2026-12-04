import fs from "node:fs";
import path from "node:path";

/**
 * Persisted Google account session.
 *
 * The YouTube scopes the app requests (`youtube.readonly`) are only useful if
 * the session survives a restart: the renderer keeps the live tokens in
 * `sessionStorage`, which is per-window, so without this store every launch
 * reverted to anonymous playback and forced a fresh consent screen. This file
 * is the durable copy — written by the main process, encrypted with the OS
 * keychain through `safeStorage` (the same cipher the API session uses in
 * `auth-session-store.ts`), and only exposed to the renderer as opaque
 * load/save/clear calls.
 *
 * If the OS keychain is unavailable (some Linux desktops without a secret
 * service) the session is still persisted, but in plain text with mode 0600 —
 * the store reports which format it used so the caller can decide.
 */

export interface StoredGoogleSession {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms. */
  expiresAt: number;
}

export interface GoogleSessionCipher {
  available: () => boolean;
  encrypt: (plain: string) => Buffer;
  decrypt: (data: Buffer) => string;
}

const ENCRYPTED_PREFIX = "neritium-google-session-v1:";
const PLAIN_PREFIX = "plain:";

function isStoredGoogleSession(value: unknown): value is StoredGoogleSession {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.accessToken === "string" &&
    candidate.accessToken.length > 0 &&
    typeof candidate.refreshToken === "string" &&
    Number.isFinite(Number(candidate.expiresAt))
  );
}

function normalize(value: unknown): StoredGoogleSession | null {
  if (!isStoredGoogleSession(value)) return null;
  return {
    accessToken: value.accessToken,
    refreshToken: value.refreshToken,
    expiresAt: Number(value.expiresAt),
  };
}

export class GoogleSessionStore {
  constructor(
    private readonly filePath: string,
    private readonly cipher: GoogleSessionCipher,
  ) {}

  load(): StoredGoogleSession | null {
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, "utf8");
    } catch {
      return null;
    }

    try {
      if (raw.startsWith(ENCRYPTED_PREFIX)) {
        // A session encrypted by another OS user / a reset keychain cannot be
        // decrypted; treat it as absent instead of leaking an exception.
        if (!this.cipher.available()) return null;
        const plain = this.cipher.decrypt(
          Buffer.from(raw.slice(ENCRYPTED_PREFIX.length), "base64"),
        );
        return normalize(JSON.parse(plain));
      }
      if (raw.startsWith(PLAIN_PREFIX)) {
        return normalize(JSON.parse(raw.slice(PLAIN_PREFIX.length)));
      }
      return null;
    } catch {
      return null;
    }
  }

  save(session: StoredGoogleSession): boolean {
    const normalized = normalize(session);
    if (!normalized) return false;

    const encrypted = this.cipher.available();
    const payload = encrypted
      ? ENCRYPTED_PREFIX + this.cipher.encrypt(JSON.stringify(normalized)).toString("base64")
      : PLAIN_PREFIX + JSON.stringify(normalized);

    const tempPath = `${this.filePath}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(tempPath, payload, { encoding: "utf8", mode: 0o600 });
      // A rename keeps a half-written file from replacing a valid session.
      fs.renameSync(tempPath, this.filePath);
      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch {
        // Windows has no POSIX modes; the ACL inherited from userData applies.
      }
      return true;
    } catch {
      try {
        fs.rmSync(tempPath, { force: true });
      } catch {
        // best effort
      }
      return false;
    }
  }

  clear(): boolean {
    try {
      fs.rmSync(this.filePath, { force: true });
      return true;
    } catch {
      return false;
    }
  }
}

/** Path of the persisted session inside Electron's per-user data directory. */
export function googleSessionPath(userDataDir: string): string {
  return path.join(userDataDir, "accounts", "google-session.json");
}
