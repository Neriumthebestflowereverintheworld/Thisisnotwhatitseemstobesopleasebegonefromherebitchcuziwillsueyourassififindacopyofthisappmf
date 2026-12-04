import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GoogleSessionStore,
  googleSessionPath,
  type GoogleSessionCipher,
} from "./google-session-store";

const session = {
  accessToken: "access-1",
  refreshToken: "refresh-1",
  expiresAt: 1_800_000_000_000,
};

const xorCipher: GoogleSessionCipher = {
  available: () => true,
  encrypt: (plain) => Buffer.from(Buffer.from(plain, "utf8").map((b) => b ^ 0x5a)),
  decrypt: (data) => Buffer.from(data.map((b) => b ^ 0x5a)).toString("utf8"),
};

describe("GoogleSessionStore", () => {
  let dir: string;
  let file: string;

  const createStore = (cipher: GoogleSessionCipher = xorCipher) =>
    new GoogleSessionStore(file, cipher);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "neritium-google-"));
    file = googleSessionPath(dir);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips a session through the cipher", () => {
    const store = createStore();
    expect(store.save(session)).toBe(true);

    const raw = fs.readFileSync(file, "utf8");
    expect(raw.startsWith("neritium-google-session-v1:")).toBe(true);
    // The refresh token must not be readable from disk.
    expect(raw).not.toContain("refresh-1");

    expect(store.load()).toEqual(session);
  });

  it("falls back to a 0600 plain-text file when the keychain is unavailable", () => {
    const store = createStore({ ...xorCipher, available: () => false });
    expect(store.save(session)).toBe(true);

    const raw = fs.readFileSync(file, "utf8");
    expect(raw.startsWith("plain:")).toBe(true);

    if (process.platform !== "win32") {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }
    expect(store.load()).toEqual(session);
  });

  it("treats an encrypted file as absent once the keychain is gone", () => {
    createStore().save(session);
    const lockedOut = createStore({ ...xorCipher, available: () => false });
    expect(lockedOut.load()).toBeNull();
  });

  it("returns null for a missing or corrupt file", () => {
    const store = createStore();
    expect(store.load()).toBeNull();

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "not a session", "utf8");
    expect(store.load()).toBeNull();
  });

  it("rejects a session without an access token", () => {
    const store = createStore();
    expect(store.save({ ...session, accessToken: "" })).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("clears the persisted session", () => {
    const store = createStore();
    store.save(session);
    expect(store.clear()).toBe(true);
    expect(store.load()).toBeNull();
    expect(fs.existsSync(file)).toBe(false);
  });
});
