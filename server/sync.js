'use strict';
// Keeps the local copy of tickets and users up to date by asking each app what changed.
const { get, all, run } = require('./db');
const adapter = require('./adapter');
const { APPS } = require('./apps');

const USER_TTL_MS = 60 * 60 * 1000;

async function upsertTicket(app, t) {
  if (!t || t.id === undefined || t.id === null) throw new Error(`a ticket from ${app.name} has no "id" field. It sent: ${JSON.stringify(t).slice(0, 160)}`);
  const now = new Date().toISOString();
  t = Object.assign({}, t, { id: String(t.id), subject: t.subject ?? '(no subject)', status: t.status ?? 'open', priority: t.priority ?? 'normal', channel: t.channel ?? 'in_app',
    user_id: t.user_id !== undefined && t.user_id !== null ? String(t.user_id) : null, user_email: t.user_email ?? null, assignee: t.assignee ?? null, created_at: t.created_at ?? now, updated_at: t.updated_at ?? t.created_at ?? now });
  const msgs = Array.isArray(t.messages) ? t.messages : [];
  const last = msgs[msgs.length - 1];
  const before = await get('SELECT updated_at, unread FROM tickets WHERE app = ? AND ext_id = ?', app.key, t.id);
  const beforeCount = (await get('SELECT COUNT(*) AS n FROM messages WHERE app = ? AND ext_id = ?', app.key, t.id)).n;
  let unread = before ? before.unread : (last && last.type === 'user' ? 1 : 0);
  if (before && msgs.length > beforeCount && last && last.type === 'user') unread = 1; // a new message from the user
  await run(`INSERT INTO tickets (app, ext_id, subject, status, priority, channel, user_ext_id, user_email, assignee, created_at, updated_at, unread)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(app, ext_id) DO UPDATE SET subject=excluded.subject, status=excluded.status, priority=excluded.priority, channel=excluded.channel,
         user_ext_id=excluded.user_ext_id, user_email=excluded.user_email, assignee=excluded.assignee, updated_at=excluded.updated_at, unread=excluded.unread`,
  app.key, t.id, t.subject, t.status, t.priority, t.channel, t.user_id, t.user_email, t.assignee, t.created_at, t.updated_at, unread);
  for (const [i, m0] of msgs.entries()) {
    const m = Object.assign({}, m0, { id: String(m0.id ?? i), type: m0.type ?? 'user', author: m0.author ?? '', body_text: m0.body_text ?? m0.body ?? '', created_at: m0.created_at ?? t.created_at });
    await run(`INSERT INTO messages (app, ext_id, msg_id, type, author, body_text, attachments, created_at) VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(app, ext_id, msg_id) DO UPDATE SET type=excluded.type, author=excluded.author, body_text=excluded.body_text, attachments=excluded.attachments`,
    app.key, t.id, m.id, m.type, m.author, m.body_text, JSON.stringify(m.attachments || []), m.created_at);
  }
}

async function ensureUser(app, extId) {
  if (!extId) return;
  const row = await get('SELECT fetched_at FROM users WHERE app = ? AND ext_id = ?', app.key, extId);
  if (row && Date.now() - row.fetched_at < USER_TTL_MS) return;
  try {
    const u = await adapter.getUser(app, extId);
    await run(`INSERT INTO users (app, ext_id, name, email, plan, account_status, created_at, last_active_at, admin_url, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(app, ext_id) DO UPDATE SET name=excluded.name, email=excluded.email, plan=excluded.plan, account_status=excluded.account_status,
           last_active_at=excluded.last_active_at, admin_url=excluded.admin_url, fetched_at=excluded.fetched_at`,
    app.key, extId, u.name, u.email, u.plan, u.account_status, u.created_at, u.last_active_at, u.admin_url, Date.now());
  } catch (e) { /* the user stays unknown until the app can answer */ }
}

async function syncTicket(app, extId) {
  const t = await adapter.getTicket(app, extId);
  await upsertTicket(app, t);
  await ensureUser(app, t.user_id);
  return t;
}

async function syncApp(app, { full = false } = {}) {
  if (!app.enabled || !app.configured) return 0;
  const st = await get('SELECT last_sync FROM sync_state WHERE app = ?', app.key);
  const since = full ? undefined : st?.last_sync;
  const started = new Date(Date.now() - 5000).toISOString(); // small overlap so nothing slips between runs
  let cursor, n = 0;
  do {
    const page = await adapter.listTickets(app, { updated_since: since, limit: 100, cursor });
    for (const item of page.items) { await syncTicket(app, item.id); n++; }
    cursor = page.next_cursor;
  } while (cursor);
  await run('INSERT INTO sync_state (app, last_sync) VALUES (?,?) ON CONFLICT(app) DO UPDATE SET last_sync = excluded.last_sync', app.key, started);
  return n;
}
async function recordSync(app, n, err) {
  await run(`INSERT INTO app_health (app, sync_error, sync_count, synced_at) VALUES (?,?,?,?)
       ON CONFLICT(app) DO UPDATE SET sync_error = excluded.sync_error, sync_count = COALESCE(excluded.sync_count, app_health.sync_count), synced_at = excluded.synced_at`,
  app.key, err ? String(err).slice(0, 400) : null, err ? null : n, new Date().toISOString());
}
async function syncAppTracked(app, opts) {
  try { const n = await syncApp(app, opts); await recordSync(app, n, null); return n; } catch (e) { await recordSync(app, 0, e.message); throw e; }
}

async function checkHealth(app) {
  if (!app.enabled) return;
  const t0 = Date.now();
  let ok = 0, caps = null, error = null;
  let status = null, manifest = null;
  try { const h = await adapter.health(app); if (!h || typeof h !== 'object') throw new Error(`${app.name} answered GET /health with an empty or non-JSON reply. The address is probably not the Support API root, or the app has not built the endpoints in the integration spec yet.`); ok = h.status === 'ok' ? 1 : 0; caps = Array.isArray(h.capabilities) ? h.capabilities : (h.capabilities && typeof h.capabilities === 'object' ? Object.keys(h.capabilities).filter((k) => h.capabilities[k]) : []);
    // spec v4 flags -> the older endpoint names the Apps page uses
    if (caps.includes('actions') && !caps.includes('users.actions')) caps.push('users.actions');
    if (caps.includes('activity') && !caps.includes('users.activity')) caps.push('users.activity');
    // optional extras: status and manifest. Failure here never marks the app as down.
    status = await adapter.getStatus(app).then((s) => (s && ['operational', 'degraded', 'outage'].includes(s.state) ? { state: s.state, message: String(s.message || '').slice(0, 300), updatedAt: s.updated_at || null } : null)).catch(() => null);
    manifest = caps.includes('sections') || caps.includes('billing') ? await adapter.getManifest(app).then((m) => (m && typeof m === 'object' ? { userLabel: m.user_label || null, adminUrl: m.admin_url || null, statusPageUrl: m.status_page_url || null, sections: Array.isArray(m.sections) ? m.sections.map((x) => ({ id: x.id, title: x.title, layout: x.layout })) : [] } : null)).catch(() => null) : null;
  } catch (e) { error = e.message; }
  await run(`INSERT INTO app_health (app, checked_at, ok, latency_ms, capabilities, error, app_status, manifest) VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(app) DO UPDATE SET checked_at=excluded.checked_at, ok=excluded.ok, latency_ms=excluded.latency_ms, capabilities=excluded.capabilities, error=excluded.error, app_status=excluded.app_status, manifest=excluded.manifest`,
  app.key, new Date().toISOString(), ok, Date.now() - t0, JSON.stringify(caps), error, status ? JSON.stringify(status) : null, manifest ? JSON.stringify(manifest) : null);
}

const lastLogged = {};
async function syncAll(opts) {
  const results = {};
  await Promise.all(APPS.map(async (app) => {
    try { await checkHealth(app); results[app.key] = await syncAppTracked(app, opts); lastLogged[app.key] = null; }
    catch (e) { results[app.key] = `error: ${e.message}`; if (lastLogged[app.key] !== e.message) console.warn(`[sync ${app.key}] ${e.message}`); lastLogged[app.key] = e.message; }
  }));
  return results;
}

module.exports = { syncTicket, syncApp: syncAppTracked, syncAll, checkHealth, ensureUser };
