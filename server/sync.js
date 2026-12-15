'use strict';
// Keeps the local copy of tickets and users up to date by asking each app what changed.
const { get, all, run } = require('./db');
const adapter = require('./adapter');
const { APPS } = require('./apps');

const USER_TTL_MS = 60 * 60 * 1000;
const CONCURRENCY = Number(process.env.NEXUS_SYNC_CONCURRENCY) || 8;            // how many tickets are fetched from one app at the same time
const EXTRAS_EVERY_MS = 5 * 60 * 1000; // app status and manifest change rarely, so ask every 5 minutes, not every minute

// Runs fn over items, at most n at a time.
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const it = items[i++]; await fn(it); } }));
}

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
  await run(`INSERT INTO tickets (app, ext_id, subject, status, priority, channel, user_ext_id, user_email, assignee, created_at, updated_at, unread, user_name)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(app, ext_id) DO UPDATE SET subject=excluded.subject, status=excluded.status, priority=excluded.priority, channel=excluded.channel,
         user_ext_id=excluded.user_ext_id, user_email=excluded.user_email, assignee=excluded.assignee, updated_at=excluded.updated_at, unread=excluded.unread,
         user_name=COALESCE(excluded.user_name, tickets.user_name)`,
  app.key, t.id, t.subject, t.status, t.priority, t.channel, t.user_id, t.user_email, t.assignee, t.created_at, t.updated_at, unread, t.user_name ? String(t.user_name).slice(0, 200) : null);
  for (const [i, m0] of msgs.entries()) {
    const m = Object.assign({}, m0, { id: String(m0.id ?? i), type: m0.type ?? 'user', author: m0.author ?? '', body_text: m0.body_text ?? m0.body ?? '', created_at: m0.created_at ?? t.created_at });
    await run(`INSERT INTO messages (app, ext_id, msg_id, type, author, body_text, attachments, created_at) VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(app, ext_id, msg_id) DO UPDATE SET type=excluded.type, author=excluded.author, body_text=excluded.body_text, attachments=excluded.attachments`,
    app.key, t.id, m.id, m.type, m.author, m.body_text, JSON.stringify(m.attachments || []), m.created_at);
  }
}

const emptyTried = {};
const userFail = {}; // app:ext -> { msg, at }  (kept in memory; shown to support instead of a silent blank)
// Fetches and stores one user. Returns { ok, error }. Never throws, but never hides a failure either.
// Guest or registered? Apps may say it as account_type ("guest"/"registered"), is_guest (true/false) or similar.
function acctType(u) {
  const raw = u.account_type ?? u.user_type ?? u.type;
  if (typeof raw === 'string') { const r = raw.toLowerCase(); if (/guest|anonym|visitor|unregist/.test(r)) return 'guest'; if (/regist|member|full|standard|account/.test(r)) return 'registered'; }
  if (u.is_guest === true || u.guest === true) return 'guest';
  if (u.is_guest === false || u.guest === false || u.is_registered === true) return 'registered';
  return null;
}
// Earlier ids of the same person (a guest id before they registered).
function aliasesOf(u) {
  const v = u.previous_ids ?? u.merged_from ?? u.former_ids ?? u.aliases;
  return Array.isArray(v) ? v.map((x) => String(x && typeof x === 'object' ? x.id : x)).filter(Boolean).slice(0, 20) : [];
}
async function ensureUser(app, extId, { force = false, email = null, name = null } = {}) {
  if (!extId) return { ok: false, error: 'The ticket has no user id.' };
  const row = await get('SELECT fetched_at, name FROM users WHERE app = ? AND ext_id = ?', app.key, extId);
  const idName = row && (String(row.name) === String(extId) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(row.name))); // an old record that kept the id as the name is fetched again
  if (!force && row && !idName && Date.now() - row.fetched_at < USER_TTL_MS) return { ok: true };
  try {
    const u0 = await adapter.getUserSmart(app, extId, email);
    const u = Object.assign({}, u0);
    u.name = u.name || [u.first_name, u.last_name].filter(Boolean).join(' ') || u.full_name || u.username || name || u.email || email || String(extId);
    u.email = u.email || email || null;
    const real = u0.id != null && String(u0.id) !== '' ? String(u0.id) : String(extId);
    const al = aliasesOf(u);
    if (real !== String(extId)) { // the app answered with a different id for this person (an old guest id): keep one record, under the id the app uses now
      if (!al.includes(String(extId))) al.push(String(extId));
      await run('UPDATE tickets SET user_ext_id = ? WHERE app = ? AND user_ext_id = ?', real, app.key, String(extId));
      await run('DELETE FROM users WHERE app = ? AND ext_id = ?', app.key, String(extId));
      extId = real;
    }
    await run(`INSERT INTO users (app, ext_id, name, email, plan, account_status, created_at, last_active_at, admin_url, fetched_at, account_type, aliases) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(app, ext_id) DO UPDATE SET name=excluded.name, email=excluded.email, plan=excluded.plan, account_status=excluded.account_status,
           last_active_at=excluded.last_active_at, admin_url=excluded.admin_url, fetched_at=excluded.fetched_at, account_type=excluded.account_type, aliases=excluded.aliases`,
    app.key, extId, u.name, u.email, u.plan == null ? null : String(u.plan), u.account_status == null ? null : String(u.account_status), u.created_at || null, u.last_active_at || null, u.admin_url || null, Date.now(), acctType(u), JSON.stringify(al));
    delete userFail[`${app.key}:${extId}`];
    return { ok: true };
  } catch (e) {
    const msg = e.status ? `${app.name} answered ${e.status} when asked for user ${extId}: ${e.message}` : e.message;
    userFail[`${app.key}:${extId}`] = { msg, at: Date.now() };
    const st = (adapter.stats[app.key] ||= { calls: 0, errors: 0 }); st.lastUserError = msg;
    return { ok: false, error: msg };
  }
}
// Finds the id the app itself uses for a person, from the id on the ticket and/or the email. Returns null if the app cannot say.
async function resolveUserId(app, extId, email) {
  if (extId) { // an old (guest) id that the person has since replaced by a registered one
    const al = await get('SELECT ext_id FROM users WHERE app = ? AND aliases LIKE ? AND ext_id <> ? LIMIT 1', app.key, `%${JSON.stringify(String(extId))}%`, String(extId));
    if (al) return String(al.ext_id);
  }
  if (email) { // first, a person this Nexus already knows under the same email (other tickets of theirs got through)
    const k = await get('SELECT ext_id FROM users WHERE app = ? AND LOWER(email) = LOWER(?) AND ext_id <> ? LIMIT 1', app.key, email, extId || '');
    if (k) return String(k.ext_id);
  }
  try { const u = await adapter.getUserSmart(app, extId || email, email); return u && u.id != null ? String(u.id) : null; } catch { return null; } // else ask the app, if it can search by email
}
// Any ticket whose user is not stored yet gets another try after each sync (not more often than every 5 minutes per user).
async function backfillUsers(app) {
  const rows = await all(`SELECT DISTINCT t.user_ext_id AS id, t.user_email AS email FROM tickets t LEFT JOIN users u ON u.app = t.app AND u.ext_id = t.user_ext_id
    WHERE t.app = ? AND t.user_ext_id IS NOT NULL AND u.ext_id IS NULL LIMIT 200`, app.key);
  const noId = await all('SELECT ext_id, user_email FROM tickets WHERE app = ? AND (user_ext_id IS NULL OR user_ext_id = \'\') AND user_email IS NOT NULL LIMIT 100', app.key);
  await pool(noId.filter((r) => !(userFail[`${app.key}:${r.user_email}`] && Date.now() - userFail[`${app.key}:${r.user_email}`].at < 5 * 60000)), CONCURRENCY, async (r) => {
    const id = await resolveUserId(app, null, r.user_email);
    if (id) { await run('UPDATE tickets SET user_ext_id = ? WHERE app = ? AND ext_id = ?', id, app.key, r.ext_id); await ensureUser(app, id, { force: true, email: r.user_email }); }
    else userFail[`${app.key}:${r.user_email}`] = { msg: 'no id', at: Date.now() };
  });
  const due = rows.filter((r) => !(userFail[`${app.key}:${r.id}`] && Date.now() - userFail[`${app.key}:${r.id}`].at < 5 * 60000));
  await pool(due, CONCURRENCY, (r) => ensureUser(app, r.id, { force: true, email: r.email }));
}

async function syncTicket(app, extId, nameHint) {
  const t = await adapter.getTicket(app, extId);
  if (!t.user_name && nameHint) t.user_name = nameHint; // the list names the person even when the single-ticket reply does not
  await upsertTicket(app, t);
  await ensureUser(app, t.user_id, { email: t.user_email, name: t.user_name });
  return t;
}

async function syncApp(app, { full = false } = {}) {
  if (!app.enabled || !app.configured) return 0;
  const st = await get('SELECT last_sync FROM sync_state WHERE app = ?', app.key);
  const since = full ? undefined : st?.last_sync;
  const started = new Date(Date.now() - 5000).toISOString(); // small overlap so nothing slips between runs
  let cursor, n = 0;
  // What we already hold, so a ticket that has not changed is never downloaded again. Some apps ignore
  // updated_since and return every ticket each time; without this check each cycle would re-fetch them all.
  const rowsK = await all('SELECT ext_id, updated_at, user_name FROM tickets WHERE app = ?', app.key);
  const known = new Map(rowsK.map((r) => [r.ext_id, r.updated_at])), knownName = new Map(rowsK.map((r) => [r.ext_id, r.user_name]));
  // Tickets we hold with no messages (stored before the messages could be read) are fetched again, at most every 10 minutes each.
  const empty = new Set((await all('SELECT t.ext_id FROM tickets t WHERE t.app = ? AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.app = t.app AND m.ext_id = t.ext_id)', app.key)).map((r) => r.ext_id).filter((id) => {
    if (Date.now() - (emptyTried[`${app.key}:${id}`] || 0) < 10 * 60000) return false; emptyTried[`${app.key}:${id}`] = Date.now(); return true; }));
  do {
    const page = await adapter.listTickets(app, { updated_since: since, limit: 100, cursor });
    const changed = page.items.filter((it) => it.id !== undefined && (known.get(String(it.id)) !== (it.updated_at ?? it.created_at) || empty.has(String(it.id))));
    const changedIds = new Set(changed.map((it) => String(it.id)));
    for (const it of page.items) { // a ticket that did not change still gets its person's name from the list
      if (it.id !== undefined && it.user_name && !changedIds.has(String(it.id)) && knownName.get(String(it.id)) !== String(it.user_name)) await run('UPDATE tickets SET user_name = ? WHERE app = ? AND ext_id = ?', String(it.user_name).slice(0, 200), app.key, String(it.id));
    }
    await pool(changed, CONCURRENCY, async (item) => { await syncTicket(app, item.id, item.user_name); n++; });
    cursor = page.next_cursor;
  } while (cursor);
  await backfillUsers(app);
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

const lastExtras = {};
async function checkHealth(app, force = false) {
  if (!app.enabled) return;
  const t0 = Date.now();
  let ok = 0, caps = null, error = null;
  try { const h = await adapter.health(app); if (!h || typeof h !== 'object') throw new Error(`${app.name} answered GET /health with an empty or non-JSON reply. The address is probably not the Support API root, or the app has not built the endpoints in the integration spec yet.`); ok = h.status === 'ok' ? 1 : 0; caps = Array.isArray(h.capabilities) ? h.capabilities : (h.capabilities && typeof h.capabilities === 'object' ? Object.keys(h.capabilities).filter((k) => h.capabilities[k]) : []);
    // spec v4 flags -> the older endpoint names the Apps page uses
    if (caps.includes('actions') && !caps.includes('users.actions')) caps.push('users.actions');
    if (caps.includes('activity') && !caps.includes('users.activity')) caps.push('users.activity');
  } catch (e) { error = e.message; }
  await run(`INSERT INTO app_health (app, checked_at, ok, latency_ms, capabilities, error) VALUES (?,?,?,?,?,?)
       ON CONFLICT(app) DO UPDATE SET checked_at=excluded.checked_at, ok=excluded.ok, latency_ms=excluded.latency_ms, capabilities=excluded.capabilities, error=excluded.error`,
  app.key, new Date().toISOString(), ok, Date.now() - t0, JSON.stringify(caps), error);
  // optional extras (status, manifest), fetched in parallel and only now and then. Failure here never marks the app as down.
  if (ok && caps && (force || !lastExtras[app.key] || Date.now() - lastExtras[app.key] > EXTRAS_EVERY_MS)) {
    lastExtras[app.key] = Date.now();
    const [st, mf] = await Promise.all([
      adapter.getStatus(app).then((x) => (x && ['operational', 'degraded', 'outage'].includes(x.state) ? { state: x.state, message: String(x.message || '').slice(0, 300), updatedAt: x.updated_at || null } : null)).catch(() => null),
      caps.includes('sections') || caps.includes('billing') ? adapter.getManifest(app).then((m) => (m && typeof m === 'object' ? { userLabel: m.user_label || null, adminUrl: m.admin_url || null, statusPageUrl: m.status_page_url || null, sections: Array.isArray(m.sections) ? m.sections.map((x) => ({ id: x.id, title: x.title, layout: x.layout })) : [] } : null)).catch(() => null) : null
    ]);
    await run('UPDATE app_health SET app_status = ?, manifest = ? WHERE app = ?', st ? JSON.stringify(st) : null, mf ? JSON.stringify(mf) : null, app.key);
  }
}

const lastLogged = {};
const running = {};   // an app that is still being synced is skipped, so slow apps do not pile up work
const failures = {};  // consecutive failed rounds per app
const retryAt = {};   // an app that keeps failing is asked less often, so one dead app cannot slow the rest
async function syncAll(opts = {}) {
  const results = {};
  await Promise.all(APPS.map(async (app) => {
    if (running[app.key]) { results[app.key] = 'still syncing'; return; }
    if (!opts.full && failures[app.key] >= 3 && Date.now() < (retryAt[app.key] || 0)) { results[app.key] = 'paused after repeated errors, retrying soon'; return; }
    running[app.key] = true; const t0 = Date.now();
    try {
      // health check and ticket sync run side by side
      const [, n] = await Promise.all([checkHealth(app, !!opts.full), syncAppTracked(app, opts)]);
      results[app.key] = n; lastLogged[app.key] = null; failures[app.key] = 0;
    } catch (e) {
      results[app.key] = `error: ${e.message}`; failures[app.key] = (failures[app.key] || 0) + 1;
      retryAt[app.key] = Date.now() + Math.min(5 * 60000, 30000 * 2 ** failures[app.key]);
      if (lastLogged[app.key] !== e.message) console.warn(`[sync ${app.key}] ${e.message}`); lastLogged[app.key] = e.message;
    } finally { running[app.key] = false; (adapter.stats[app.key] ||= { calls: 0, errors: 0 }).lastSyncMs = Date.now() - t0; }
  }));
  return results;
}

module.exports = { userFail, syncTicket, syncApp: syncAppTracked, syncAll, checkHealth, ensureUser, resolveUserId };
