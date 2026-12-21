import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import pg from 'pg';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  meta_value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS articles (
  code TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  line TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT '',
  system_qty REAL,
  location TEXT NOT NULL DEFAULT '',
  brand TEXT NOT NULL DEFAULT '',
  family TEXT NOT NULL DEFAULT '',
  subfamily TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS equivalences (
  id TEXT PRIMARY KEY,
  article_code TEXT NOT NULL,
  barcode TEXT NOT NULL,
  qty REAL NOT NULL,
  package_name TEXT NOT NULL DEFAULT '',
  package_unit TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_eq_unique ON equivalences(article_code, barcode);
CREATE INDEX IF NOT EXISTS idx_eq_barcode ON equivalences(barcode);

CREATE TABLE IF NOT EXISTS inventory_sessions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  session_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS participants (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'invited',
  zones TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  joined_at TEXT,
  revoked_at TEXT,
  last_seen_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_participants_session ON participants(session_id);

CREATE TABLE IF NOT EXISTS count_lines (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  article_code TEXT NOT NULL,
  description TEXT NOT NULL,
  line_name TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT '',
  zone TEXT NOT NULL,
  qty REAL NOT NULL,
  qty_boxes REAL,
  pieces_per_box REAL,
  input_mode TEXT NOT NULL,
  unknown_item INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  captured_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  voided_at TEXT,
  voided_by TEXT,
  void_reason TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_lines_client ON count_lines(participant_id, client_id);
CREATE INDEX IF NOT EXISTS idx_lines_session ON count_lines(session_id, status);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_session ON audit_log(session_id, created_at);

CREATE TABLE IF NOT EXISTS participant_clears (
  participant_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  cleared_at TEXT NOT NULL,
  last_cleared_capture TEXT
);

CREATE TABLE IF NOT EXISTS reset_discards (
  session_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  discarded_at TEXT NOT NULL,
  PRIMARY KEY (session_id, client_id)
);
`;

function sslOption(connectionString) {
  if (process.env.DATABASE_SSL === 'disable') return false;
  if (process.env.DATABASE_SSL === 'require') return { rejectUnauthorized: false };
  let host = '';
  try {
    host = new URL(connectionString).hostname;
  } catch {
    return false;
  }
  if (!host || host === 'localhost' || host === '127.0.0.1' || !host.includes('.')) return false;
  return { rejectUnauthorized: false };
}

class SqliteDatabase {
  constructor(raw) {
    this.raw = raw;
    this.driver = 'sqlite';
  }

  async all(sql, params = []) {
    return this.raw.prepare(sql).all(...params);
  }

  async get(sql, params = []) {
    return this.raw.prepare(sql).get(...params) || null;
  }

  async run(sql, params = []) {
    const info = this.raw.prepare(sql).run(...params);
    return { changes: info.changes };
  }

  async exec(sql) {
    this.raw.exec(sql);
  }

  async transaction(fn) {
    this.raw.exec('BEGIN IMMEDIATE');
    try {
      const result = await fn(this);
      this.raw.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.raw.exec('ROLLBACK'); } catch { /* already closed */ }
      throw error;
    }
  }

  async close() {
    this.raw.close();
  }
}

class PgDatabase {
  constructor(pool, client = null) {
    this.pool = pool;
    this.client = client;
    this.driver = 'postgres';
  }

  runner() {
    return this.client || this.pool;
  }

  async query(sql, params = []) {
    let index = 0;
    const text = sql.replace(/\?/g, () => `$${++index}`);
    return this.runner().query(text, params);
  }

  async all(sql, params = []) {
    const result = await this.query(sql, params);
    return result.rows;
  }

  async get(sql, params = []) {
    const rows = await this.all(sql, params);
    return rows[0] || null;
  }

  async run(sql, params = []) {
    const result = await this.query(sql, params);
    return { changes: result.rowCount };
  }

  async exec(sql) {
    await this.runner().query(sql);
  }

  async transaction(fn) {
    const client = await this.pool.connect();
    const tx = new PgDatabase(this.pool, client);
    try {
      await client.query('BEGIN');
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* ignore */ }
      throw error;
    } finally {
      client.release();
    }
  }

  async close() {
    if (!this.client) await this.pool.end();
  }
}

export async function openDatabase({ databaseUrl, sqlitePath }) {
  if (databaseUrl) {
    const pool = new pg.Pool({
      connectionString: databaseUrl,
      ssl: sslOption(databaseUrl),
      max: 10,
    });
    return new PgDatabase(pool);
  }
  fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
  const raw = new Database(sqlitePath);
  raw.pragma('journal_mode = WAL');
  raw.pragma('foreign_keys = ON');
  raw.pragma('busy_timeout = 5000');
  return new SqliteDatabase(raw);
}

export async function migrate(db) {
  const statements = SCHEMA.split(';').map((part) => part.trim()).filter(Boolean);
  for (const statement of statements) await db.exec(statement);
  await ensureColumn(db, 'inventory_sessions', 'count_epoch', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn(db, 'inventory_sessions', 'reset_at', 'TEXT');
  await ensureColumn(db, 'count_lines', 'note', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(db, 'count_lines', 'department', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(db, 'count_lines', 'unit_cost', db.driver === 'postgres' ? 'DOUBLE PRECISION' : 'REAL');
}

// Agrega una columna si no existe (SQLite y Postgres).
export async function ensureColumn(db, table, column, definition) {
  if (db.driver === 'postgres') {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${definition}`);
    return;
  }
  const cols = await db.all(`PRAGMA table_info(${table})`);
  if (!cols.some((col) => col.name === column)) {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
