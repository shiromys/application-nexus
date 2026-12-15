'use strict';
// Database: PostgreSQL. The address comes from DATABASE_URL (in .env on your computer, from Railway when hosted).
// The Nexus keeps a COPY of tickets so the inbox is fast; the apps remain the source of truth.
const { Pool, types } = require('pg');
const env = require('./env');

types.setTypeParser(20, (v) => Number(v)); // counts and sums arrive as numbers, not text

if (!env.DATABASE_URL) {
  console.error('\n  DATABASE_URL is not set. Add it to the .env file, for example:\n  DATABASE_URL=postgres://postgres:YOUR_PASSWORD@localhost:5432/nexus\n');
  process.exit(1);
}
const local = /@(localhost|127\.0\.0\.1|[a-z0-9.-]+\.railway\.internal)[:/]/.test(env.DATABASE_URL);
const pool = new Pool({ connectionString: env.DATABASE_URL, max: 10, ssl: local || env.DATABASE_SSL === '0' ? false : { rejectUnauthorized: false } });
pool.on('error', (e) => console.warn('[database] ' + e.message));

const SCHEMA = `
CREATE TABLE IF NOT EXISTS agents (
  id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','agent','viewer')), apps TEXT NOT NULL DEFAULT '*',
  pass_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, last_login TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, agent_id INTEGER NOT NULL, expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS tickets (
  app TEXT NOT NULL, ext_id TEXT NOT NULL, subject TEXT, status TEXT, priority TEXT, channel TEXT,
  user_ext_id TEXT, user_email TEXT, assignee TEXT, created_at TEXT, updated_at TEXT,
  unread INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (app, ext_id)
);
CREATE TABLE IF NOT EXISTS messages (
  app TEXT NOT NULL, ext_id TEXT NOT NULL, msg_id TEXT NOT NULL, type TEXT, author TEXT,
  body_text TEXT, attachments TEXT, created_at TEXT, PRIMARY KEY (app, ext_id, msg_id)
);
CREATE TABLE IF NOT EXISTS users (
  app TEXT NOT NULL, ext_id TEXT NOT NULL, name TEXT, email TEXT, plan TEXT, account_status TEXT,
  created_at TEXT, last_active_at TEXT, admin_url TEXT, fetched_at BIGINT, PRIMARY KEY (app, ext_id)
);
CREATE TABLE IF NOT EXISTS audit (
  id SERIAL PRIMARY KEY, at TEXT NOT NULL, who TEXT NOT NULL, app TEXT, action TEXT NOT NULL, ref TEXT
);
CREATE TABLE IF NOT EXISTS escalations (
  id TEXT PRIMARY KEY, app TEXT NOT NULL, ticket_ext_id TEXT NOT NULL, to_email TEXT NOT NULL, cc TEXT,
  severity TEXT, category TEXT, impact TEXT, flags TEXT, sla_min INTEGER, tat_min INTEGER, tat_custom TEXT,
  sla_due TEXT, tat_due TEXT, sla_label TEXT, tat_label TEXT, summary TEXT, checked TEXT, action TEXT,
  include_msg INTEGER, include_email INTEGER, raised_by TEXT, raised_at TEXT, status TEXT,
  ack_at TEXT, resolved_at TEXT, history TEXT, email_subject TEXT, email_text TEXT, email_html TEXT,
  token TEXT, sla_reminded INTEGER DEFAULT 0, tat_reminded INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (
  id SERIAL PRIMARY KEY, at TEXT NOT NULL, to_email TEXT, cc TEXT, subject TEXT,
  text TEXT, html TEXT, kind TEXT, status TEXT
);
CREATE TABLE IF NOT EXISTS app_health (
  app TEXT PRIMARY KEY, checked_at TEXT, ok INTEGER, latency_ms INTEGER, capabilities TEXT, error TEXT, last_webhook_at TEXT
);
CREATE TABLE IF NOT EXISTS apps (
  key TEXT PRIMARY KEY, name TEXT NOT NULL, hue INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, mock INTEGER NOT NULL DEFAULT 0,
  base_url TEXT NOT NULL DEFAULT '', api_key_enc TEXT NOT NULL DEFAULT '', secret_enc TEXT NOT NULL DEFAULT '', key_hint TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_state (app TEXT PRIMARY KEY, last_sync TEXT);
`;

// SQL in this code base uses ? placeholders; PostgreSQL wants $1, $2 ...
function convert(sql) { let n = 0, inq = false, out = ''; for (const ch of sql) { if (ch === "'") inq = !inq; out += ch === '?' && !inq ? '$' + (++n) : ch; } return out; }
const norm = (a) => a.map((x) => (x === undefined ? null : typeof x === 'boolean' ? (x ? 1 : 0) : x));
const q = (sql, a) => pool.query(convert(sql), norm(a));
const get = async (sql, ...a) => (await q(sql, a)).rows[0];
const all = async (sql, ...a) => (await q(sql, a)).rows;
const run = async (sql, ...a) => { const r = await q(sql, a); return { changes: r.rowCount }; };

async function init() {
  await pool.query(SCHEMA);
  await pool.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS user_name TEXT');
  for (const col of ['account_type TEXT', 'aliases TEXT']) await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ${col}`);
  for (const col of ['sync_error TEXT', 'sync_count INTEGER', 'synced_at TEXT', 'app_status TEXT', 'manifest TEXT']) await pool.query(`ALTER TABLE app_health ADD COLUMN IF NOT EXISTS ${col}`);
}

async function audit(who, app, action, ref) {
  await run('INSERT INTO audit (at, who, app, action, ref) VALUES (?,?,?,?,?)', new Date().toISOString(), who, app || '', action, ref || '');
}
async function getSetting(key, fallback) {
  const r = await get('SELECT value FROM settings WHERE key = ?', key);
  return r ? JSON.parse(r.value) : fallback;
}
async function setSetting(key, value) {
  await run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}
const close = () => pool.end();

module.exports = { pool, init, get, all, run, audit, getSetting, setSetting, close };
