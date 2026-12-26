import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const SCHEMA_PATH = path.join(import.meta.dirname, "schema.sql");

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

export class Db {
  readonly raw: DatabaseSync;
  private inTx = false;

  constructor(location: string) {
    this.raw = new DatabaseSync(location);
    this.raw.exec("PRAGMA foreign_keys = ON;");
    this.raw.exec("PRAGMA busy_timeout = 3000;");
    if (location !== ":memory:") {
      try {
        this.raw.exec("PRAGMA journal_mode = WAL;");
      } catch {
        /* some filesystems don't support WAL */
      }
    }
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined {
    return this.raw.prepare(sql).get(...(params as any[])) as T | undefined;
  }

  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
    return this.raw.prepare(sql).all(...(params as any[])) as T[];
  }

  run(sql: string, ...params: unknown[]): RunResult {
    const r = this.raw.prepare(sql).run(...(params as any[]));
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  transaction<T>(fn: () => T): T {
    if (this.inTx) return fn();
    this.inTx = true;
    this.raw.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.raw.exec("COMMIT");
      return out;
    } catch (e) {
      try {
        this.raw.exec("ROLLBACK");
      } catch {
        /* ignore */
      }
      throw e;
    } finally {
      this.inTx = false;
    }
  }

  close(): void {
    this.raw.close();
  }
}

export function initSchema(db: Db): void {
  const sql = fs.readFileSync(SCHEMA_PATH, "utf8");
  db.exec(sql);
}

export function openDb(dataDirOrFile = ":memory:"): Db {
  let location = dataDirOrFile;
  if (location !== ":memory:") {
    if (!location.endsWith(".sqlite3") && !location.endsWith(".db")) {
      fs.mkdirSync(location, { recursive: true });
      location = path.join(location, "assembly.sqlite3");
    } else {
      fs.mkdirSync(path.dirname(location), { recursive: true });
    }
  }
  const db = new Db(location);
  initSchema(db);
  return db;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function getSetting(db: Db, key: string): string | undefined {
  const row = db.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", key);
  return row?.value;
}

export function setSetting(db: Db, key: string, value: string): void {
  db.run(
    "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    key,
    value,
    nowIso(),
  );
}
