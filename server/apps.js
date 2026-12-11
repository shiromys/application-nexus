'use strict';
// The list of connected applications lives in the database and is managed from the Apps page
// (admins add an app by entering its Support API address and key). API keys are stored encrypted.
// APPS and byKey are live objects: they are refreshed in place whenever an app is added or changed.
const fs = require('fs');
const path = require('path');
const env = require('./env');
const { get, all, run } = require('./db');
const { enc, dec, randomSecret } = require('./secrets');

const APPS = [];
const byKey = {};

async function load() {
  const rows = await all('SELECT * FROM apps ORDER BY sort, key');
  APPS.length = 0; for (const k of Object.keys(byKey)) delete byKey[k];
  for (const r of rows) {
    const a = { key: r.key, name: r.name, hue: r.hue, enabled: !!r.enabled, mock: !!r.mock, baseUrl: r.base_url, apiKey: dec(r.api_key_enc), webhookSecret: dec(r.secret_enc), keyHint: r.key_hint };
    a.configured = Boolean(a.baseUrl && a.apiKey);
    APPS.push(a); byKey[a.key] = a;
  }
}

// First run only: demo apps so the console is not empty. They are clearly labelled and removable from the Apps page.
async function seedDemo() {
  if (!env.MOCK || (await get('SELECT COUNT(*) AS n FROM apps')).n > 0 || (await get("SELECT 1 FROM settings WHERE key = 'demo_seeded'"))) return;
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'apps.json'), 'utf8')).filter((a) => a.enabled !== false);
  for (const [i, a] of list.entries()) await run('INSERT INTO apps (key,name,hue,enabled,mock,base_url,api_key_enc,secret_enc,key_hint,sort,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    a.key, `${a.name} (demo)`, a.hue, 1, 1, `http://127.0.0.1:${env.MOCK_PORT}/${a.key}/support/v1`, enc(`mock-key-${a.key}`), enc(`mock-secret-${a.key}`), 'demo', i, new Date().toISOString());
  await run("INSERT INTO settings (key, value) VALUES ('demo_seeded', 'true')");
}

function cleanUrl(u) {
  let x; try { x = new URL(String(u || '').trim()); } catch { throw new Error('Enter the full Support API address, starting with https://'); }
  if (!['http:', 'https:'].includes(x.protocol)) throw new Error('The address must start with http:// or https://');
  return x.toString().replace(/\/$/, '');
}
const hint = (k) => (k.length > 4 ? '••••' + k.slice(-4) : '••••');
function uniqueKey(name) {
  const base = (String(name).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10)) || 'app';
  let k = base, n = 2; while (byKey[k]) k = base.slice(0, 8) + n++;
  return k;
}

async function add({ name, baseUrl, apiKey, webhookSecret }) {
  name = String(name || '').trim().slice(0, 60); apiKey = String(apiKey || '').trim();
  if (!name) throw new Error('Enter the application name.');
  if (APPS.some((a) => a.name.toLowerCase() === name.toLowerCase())) throw new Error('An application with that name already exists.');
  if (!apiKey) throw new Error('Paste the API key the app team gave you.');
  const url = cleanUrl(baseUrl), key = uniqueKey(name), secret = String(webhookSecret || '').trim() || randomSecret();
  const hue = (APPS.length * 47 + 160) % 360;
  await run('INSERT INTO apps (key,name,hue,enabled,mock,base_url,api_key_enc,secret_enc,key_hint,sort,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    key, name, hue, 1, 0, url, enc(apiKey), enc(secret), hint(apiKey), APPS.length + 100, new Date().toISOString());
  await load(); return { app: byKey[key], webhookSecret: secret };
}
async function update(key, f) {
  const a = byKey[key]; if (!a) throw new Error('Unknown application.');
  const sets = [], args = [];
  if (f.name !== undefined) { const n = String(f.name).trim().slice(0, 60); if (!n) throw new Error('Enter a name.'); sets.push('name = ?'); args.push(n); }
  if (f.baseUrl !== undefined) { sets.push('base_url = ?'); args.push(cleanUrl(f.baseUrl)); }
  if (f.apiKey) { const k = String(f.apiKey).trim(); sets.push('api_key_enc = ?', 'key_hint = ?'); args.push(enc(k), hint(k)); }
  if (f.baseUrl !== undefined || f.apiKey) sets.push('mock = 0'); // once, whichever of the two changed
  if (f.enabled !== undefined) { sets.push('enabled = ?'); args.push(f.enabled ? 1 : 0); }
  let secret = null;
  if (f.newSecret) { secret = String(f.newSecret).trim() || randomSecret(); sets.push('secret_enc = ?'); args.push(enc(secret)); }
  if (sets.length) await run(`UPDATE apps SET ${sets.join(', ')} WHERE key = ?`, ...args, key);
  await load(); return { app: byKey[key], webhookSecret: secret };
}
async function remove(key) {
  for (const t of ['tickets', 'messages', 'users', 'sync_state', 'app_health']) await run(`DELETE FROM ${t} WHERE app = ?`, key);
  await run('DELETE FROM apps WHERE key = ?', key); await load();
}
async function init() { await load(); await seedDemo(); await load(); }

module.exports = { APPS, byKey, add, update, remove, load, init };
