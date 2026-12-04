/**
 * One SQLite file stands in for the three Cloudflare storages the stack uses:
 *
 *   D1   (playlist-worker)      → schema + migrations below, `makeD1`
 *   KV   (bot BOT_STATE)        → `kv_store` table, `makeKv`
 *   DO   (party Room, gateway,  → `do_storage`/`do_alarms` tables, durable.js
 *         voice bridge)
 *
 * D1 call shapes covered (the only ones playlist-worker uses):
 *   prepare(sql).bind(...values).run() / .first() / .all()
 */

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openStore(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS kv_store (
      key        TEXT PRIMARY KEY,
      value      TEXT,
      expires_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS do_storage (
      name  TEXT NOT NULL,
      key   TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (name, key)
    );
    CREATE TABLE IF NOT EXISTS do_alarms (
      name TEXT PRIMARY KEY,
      due  INTEGER NOT NULL
    );
  `);
  return db;
}

// ---------------------------------------------------------------------------
// KV (BOT_STATE)
// ---------------------------------------------------------------------------

export function makeKv(db) {
  return {
    async get(key) {
      const row = db
        .prepare("SELECT value, expires_at FROM kv_store WHERE key = ?")
        .get(String(key));
      if (!row) return null;
      if (row.expires_at !== null && row.expires_at <= Date.now()) {
        db.prepare("DELETE FROM kv_store WHERE key = ?").run(String(key));
        return null;
      }
      return row.value;
    },

    async put(key, value, options) {
      const expiresAt =
        options && options.expirationTtl
          ? Date.now() + options.expirationTtl * 1000
          : null;
      db.prepare(
        `INSERT INTO kv_store (key, value, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
      ).run(String(key), String(value), expiresAt);
    },

    async delete(key) {
      db.prepare("DELETE FROM kv_store WHERE key = ?").run(String(key));
    },

    async list(options) {
      const prefix = options?.prefix ?? "";
      const rows = db
        .prepare(
          "SELECT key FROM kv_store WHERE key LIKE ? ESCAPE '\\' ORDER BY key LIMIT ?",
        )
        .all(escapeLike(prefix) + "%", options?.limit ?? 1000);
      return {
        keys: rows.map((row) => ({ name: row.key })),
        list_complete: rows.length < (options?.limit ?? 1000),
      };
    },
  };
}

function escapeLike(text) {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

// ---------------------------------------------------------------------------
// D1 (playlist-worker) + migrations
// ---------------------------------------------------------------------------

export function makeD1(db, migrationsDir) {
  if (migrationsDir && fs.existsSync(migrationsDir)) {
    applyMigrations(db, migrationsDir);
  }

  return { prepare: (sql) => makeStatement(db, sql) };
}

function applyMigrations(db, migrationsDir) {
  const applied = db.prepare("PRAGMA user_version").get().user_version ?? 0;
  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  files.forEach((file, index) => {
    const version = index + 1;
    if (version <= applied) return;
    console.log(`d1: applying migration ${file}`);
    db.exec(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
    db.prepare(`PRAGMA user_version = ${version}`).run();
  });
}

/** D1 binds booleans as integers; node:sqlite refuses them — convert. */
function bindable(value) {
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
}

function makeStatement(db, sql) {
  let args = [];

  return {
    bind(...values) {
      args = values.map(bindable);
      return this;
    },

    async run() {
      const info = db.prepare(sql).run(...args);
      return {
        success: true,
        results: [],
        meta: {
          changes: Number(info.changes),
          last_row_id: Number(info.lastInsertRowid),
        },
      };
    },

    async first(column) {
      const row = db.prepare(sql).get(...args) ?? null;
      if (row === null) return null;
      if (column !== undefined) return row[column] ?? null;
      return row;
    },

    async all() {
      const rows = db.prepare(sql).all(...args);
      return { results: rows };
    },
  };
}
