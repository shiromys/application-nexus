'use strict';
// The Nexus API used by the browser app. Everything under /api needs a signed-in agent.
const crypto = require('crypto');
const express = require('express');
const env = require('./env');
const { get, all, run, audit, getSetting, setSetting } = require('./db');
const A = require('./auth');
const adapter = require('./adapter');
const sync = require('./sync');
const esc = require('./escalation');
const mail = require('./email');
const appsStore = require('./apps');
const { APPS, byKey } = appsStore;

const api = express.Router();
const webhooks = express.Router();

const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch((e) => {
  if (e instanceof adapter.AppError) return res.status(502).json({ error: e.message });
  console.error(e); res.status(500).json({ error: 'Something went wrong on the server.' });
});
const wrapFn = (f) => (typeof f === 'function' && f.length < 4 ? (req, res, next) => Promise.resolve(f(req, res, next)).catch((e) => ah(() => { throw e; })(req, res, next)) : f);
for (const r of [api, webhooks]) for (const m of ['get', 'post', 'put', 'patch', 'delete', 'use']) { const o = r[m].bind(r); r[m] = (...a) => o(...a.map(wrapFn)); }
const capList = (raw) => { let v = null; try { v = JSON.parse(raw || 'null'); } catch { /* ignore */ } return Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.keys(v).filter((k) => v[k]) : []); };
const parseJ = (x) => { try { return x ? JSON.parse(x) : null; } catch { return null; } };
const splitId = esc.splitId;
const tid = (app, ext) => `${app}-${ext}`;

// A name worth showing: not empty and not just the user's id (older records kept the id when the app sent no name).
const looksLikeId = (n, ...ids) => !n || ids.some((i) => i && String(i) === String(n)) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(n).trim()) || /^[a-z]{1,4}[-_]?[0-9a-z]{10,}$/i.test(String(n).trim());
const niceName = (n, t) => (looksLikeId(n, t.user_ext_id) ? null : n);
function shapeTicket(t, extra) {
  return Object.assign({ id: tid(t.app, t.ext_id), app: t.app, extId: t.ext_id, subject: t.subject, status: t.status, priority: t.priority, channel: t.channel,
    userId: `${t.app}:${t.user_ext_id}`, userEmail: t.user_email, userNameFromApp: t.user_name || null, assignee: t.assignee, createdAt: t.created_at, updatedAt: t.updated_at, unread: !!t.unread }, extra || {});
}
const shapeUser = (u) => u && ({ id: `${u.app}:${u.ext_id}`, app: u.app, name: u.name, email: u.email, plan: u.plan, accountStatus: u.account_status,
  createdAt: u.created_at, lastActiveAt: u.last_active_at, adminUrl: u.admin_url, accountType: u.account_type || null });

async function loadTicket(req, res) {
  const { app, ext } = splitId(req.params.id);
  if (!byKey[app] || !A.canSeeApp(req.agent, app)) { res.status(404).json({ error: 'Ticket not found.' }); return null; }
  const t = await get('SELECT * FROM tickets WHERE app = ? AND ext_id = ?', app, ext);
  if (!t) { res.status(404).json({ error: 'Ticket not found.' }); return null; }
  return t;
}

// ---------- sign in ----------
api.post('/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), key = `${email}|${req.ip}`;
  if (!A.loginAllowed(key)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
  const a = await get('SELECT * FROM agents WHERE email = ? AND active = 1', email);
  if (!a || !A.checkPassword(String(req.body.password || ''), a.pass_hash)) { A.loginFailed(key); return res.status(401).json({ error: 'Email or password is not right.' }); }
  await A.createSession(res, a.id);
  await run('UPDATE agents SET last_login = ? WHERE id = ?', new Date().toISOString(), a.id);
  await audit(a.name, '', 'Signed in');
  res.json({ me: A.shapeAgent(a) });
});
api.post('/logout', async (req, res) => { await A.clearSession(req, res); res.json({ ok: true }); });
api.get('/me', async (req, res) => { const a = await A.loadAgent(req); a ? res.json({ me: a }) : res.status(401).json({ error: 'Not signed in.' }); });

api.use(A.required);
api.use((req, res, next) => { if (req.method !== 'GET' && req.get('X-Requested-With') !== 'nexus') return res.status(403).json({ error: 'Blocked request.' }); next(); });

// ---------- your own account ----------
api.patch('/me', async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'Enter your name.' });
  await run('UPDATE agents SET name = ? WHERE id = ?', name, req.agent.id);
  await audit(name, '', 'Changed own display name');
  res.json({ me: Object.assign({}, req.agent, { name }) });
});
api.post('/sessions/revoke', async (req, res) => {
  await run('DELETE FROM sessions WHERE agent_id = ?', req.agent.id);
  await audit(req.agent.name, '', 'Signed out of all devices');
  res.json({ ok: true });
});

// ---------- first load ----------
async function appsView(agent) {
  return Promise.all(APPS.filter((a) => A.canSeeApp(agent, a.key)).map(async (a) => {
    const h = await get('SELECT * FROM app_health WHERE app = ?', a.key);
    const c = await get("SELECT COUNT(*) AS n, SUM(unread) AS u FROM tickets WHERE app = ? AND status IN ('open','pending')", a.key);
    return { key: a.key, name: a.name, hue: a.hue, enabled: a.enabled, configured: a.configured, mock: a.mock, baseUrl: a.baseUrl ? a.baseUrl.replace(/\/\/[^/@]*@/, '//') : '', keyHint: a.keyHint, webhookUrl: `${env.PUBLIC_URL}/webhooks/${a.key}`,
      health: h ? { ok: !!h.ok, latencyMs: h.latency_ms, checkedAt: h.checked_at, error: h.error, syncError: h.sync_error, syncCount: h.sync_count, capabilities: capList(h.capabilities), lastWebhookAt: h.last_webhook_at, status: parseJ(h.app_status), manifest: parseJ(h.manifest) } : null,
      openCount: c.n || 0, unreadCount: c.u || 0, calls: adapter.stats[a.key]?.calls || 0, errors: adapter.stats[a.key]?.errors || 0,
      missingUsers: (await get('SELECT COUNT(DISTINCT t.user_ext_id) AS n FROM tickets t LEFT JOIN users u ON u.app = t.app AND u.ext_id = t.user_ext_id WHERE t.app = ? AND t.user_ext_id IS NOT NULL AND u.ext_id IS NULL', a.key)).n, lastUserError: adapter.stats[a.key]?.lastUserError || null,
      avgMs: adapter.stats[a.key]?.timed ? Math.round(adapter.stats[a.key].totalMs / adapter.stats[a.key].timed) : null, lastSyncMs: adapter.stats[a.key]?.lastSyncMs ?? null,
      lastSync: (await get('SELECT last_sync FROM sync_state WHERE app = ?', a.key))?.last_sync || null };
  }));
}
api.get('/bootstrap', async (req, res) => res.json({
  me: req.agent, apps: await appsView(req.agent), settings: { contacts: await getSetting('contacts', {}), remind: await getSetting('remind', true) },
  sev: mail.SEV, cats: esc.CATS, impacts: esc.IMPACTS, flags: esc.FLAGS, statusLabels: esc.STATUS_LABEL,
  env: { publicUrl: env.PUBLIC_URL, smtp: !!env.SMTP_URL, mock: APPS.some((a) => a.mock), syncSeconds: env.SYNC_SECONDS },
  agents: (await all('SELECT email, name FROM agents WHERE active = 1')).map((a) => ({ email: a.email, name: a.name })), now: new Date().toISOString()
}));

// ---------- tickets ----------
api.get('/tickets', async (req, res) => {
  const scope = A.scopeApps(req.agent);
  const where = [], args = [];
  if (scope) { where.push(`t.app IN (${scope.map(() => '?').join(',') || "''"})`); args.push(...scope); }
  const { app, status, assignee, q } = req.query;
  if (app && byKey[app]) { where.push('t.app = ?'); args.push(app); }
  if (status && status !== 'all') { where.push('t.status = ?'); args.push(status); }
  if (assignee === 'me') { where.push('t.assignee = ?'); args.push(req.agent.email); }
  if (assignee === 'none') where.push('t.assignee IS NULL');
  if (q) {
    const like = `%${String(q).toLowerCase().slice(0, 80)}%`;
    where.push(`(LOWER(t.subject) LIKE ? OR LOWER(t.user_email) LIKE ? OR LOWER(u.name) LIKE ? OR LOWER(t.app || '-' || t.ext_id) LIKE ? OR EXISTS (SELECT 1 FROM messages m WHERE m.app = t.app AND m.ext_id = t.ext_id AND LOWER(m.body_text) LIKE ?))`);
    args.push(like, like, like, like, like);
  }
  const rows = await all(`SELECT t.*, u.name AS u_name,
      (SELECT body_text FROM messages m WHERE m.app = t.app AND m.ext_id = t.ext_id ORDER BY created_at DESC LIMIT 1) AS preview,
      (SELECT type FROM messages m WHERE m.app = t.app AND m.ext_id = t.ext_id ORDER BY created_at DESC LIMIT 1) AS last_type,
      (SELECT created_at FROM messages m WHERE m.app = t.app AND m.ext_id = t.ext_id ORDER BY created_at DESC LIMIT 1) AS last_at,
      (SELECT COUNT(*) FROM escalations e WHERE e.app = t.app AND e.ticket_ext_id = t.ext_id) AS esc_count
    FROM tickets t LEFT JOIN users u ON u.app = t.app AND u.ext_id = t.user_ext_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.updated_at DESC LIMIT 300`, ...args);
  res.json({ tickets: rows.map((r) => shapeTicket(r, { userName: niceName(r.u_name, r) || r.user_name || r.user_email || 'Unknown user', preview: (r.preview || '').slice(0, 140), lastType: r.last_type, lastAt: r.last_at, escCount: r.esc_count })) });
});

api.get('/tickets/:id', ah(async (req, res) => {
  let t = await loadTicket(req, res); if (!t) return;
  if (!t.user_ext_id && t.user_email && byKey[t.app]) { // the app sent only an email: ask it who that is, and remember the id
    const id = await sync.resolveUserId(byKey[t.app], null, t.user_email);
    if (id) { await run('UPDATE tickets SET user_ext_id = ? WHERE app = ? AND ext_id = ?', id, t.app, t.ext_id); t = await get('SELECT * FROM tickets WHERE app = ? AND ext_id = ?', t.app, t.ext_id); }
  }
  const loadMsgs = () => all('SELECT * FROM messages WHERE app = ? AND ext_id = ? ORDER BY created_at, msg_id', t.app, t.ext_id);
  let msgs = await loadMsgs(), msgNote = null;
  if (!msgs.length && byKey[t.app]?.configured) { // nothing stored: ask the app for the whole ticket right now
    try {
      const live = await sync.syncTicket(byKey[t.app], t.ext_id);
      msgs = await loadMsgs();
      if (!msgs.length) msgNote = `${byKey[t.app].name} sent this ticket with no messages (fields it sent: ${(live._keys || []).join(', ') || 'none'}). Ask the app team to include the messages in GET /tickets/${t.ext_id}.`;
    } catch (e) { msgNote = `Could not load the messages from ${byKey[t.app].name}: ${e.message}`; }
  }
  let u = await get('SELECT * FROM users WHERE app = ? AND ext_id = ?', t.app, t.user_ext_id), userError = null;
  if (!u && t.user_ext_id) u = await get('SELECT * FROM users WHERE app = ? AND aliases LIKE ?', t.app, `%${JSON.stringify(String(t.user_ext_id))}%`) || u; // ticket written under an old guest id
  if (!u && t.user_ext_id && byKey[t.app]) { // not stored yet: ask the app right now, and say why if it will not answer
    const r = await sync.ensureUser(byKey[t.app], t.user_ext_id, { force: true, email: t.user_email });
    if (r.ok) u = await get('SELECT * FROM users WHERE app = ? AND ext_id = ?', t.app, t.user_ext_id); else userError = r.error;
  } else if (!u) userError = t.user_email ? `${byKey[t.app]?.name || 'The app'} sent only the email address ${t.user_email} with this ticket, and could not match it to a user (it may not support searching users by email). Ask the app team to include the user id on every ticket.` : 'This ticket has no user id and no email, so the app cannot be asked about the person.';
  const ids = [t.user_ext_id, ...(u ? [u.ext_id, ...(parseJ(u.aliases) || [])] : [])].filter(Boolean).map(String);
  const others = ids.length ? await all(`SELECT * FROM tickets WHERE app = ? AND user_ext_id IN (${[...new Set(ids)].map(() => '?').join(',')}) AND ext_id != ? ORDER BY updated_at DESC LIMIT 10`, t.app, ...new Set(ids), t.ext_id) : [];
  const escs = (await all('SELECT * FROM escalations WHERE app = ? AND ticket_ext_id = ? ORDER BY raised_at DESC', t.app, t.ext_id)).map(esc.shape);
  if (t.unread) await run('UPDATE tickets SET unread = 0 WHERE app = ? AND ext_id = ?', t.app, t.ext_id);
  res.json({
    ticket: shapeTicket(t, { unread: false }),
    messages: msgs.map((m) => ({ id: m.msg_id, type: m.type, author: m.author, text: m.body_text, attachments: JSON.parse(m.attachments || '[]'), at: m.created_at })),
    msgNote, user: (() => { const su = shapeUser(u); if (su && looksLikeId(su.name, u.ext_id, t.user_ext_id)) su.name = t.user_name || su.email || 'Unknown user'; return su; })(), userError, otherTickets: others.map((o) => shapeTicket(o)), escalations: escs
  });
}));

api.post('/tickets/:id/messages', A.canWrite, ah(async (req, res) => {
  const t = await loadTicket(req, res); if (!t) return;
  const type = req.body.type === 'note' ? 'note' : 'reply', text = String(req.body.text || '').trim();
  if (!text || text.length > 10000) return res.status(400).json({ error: 'Write a message first (up to 10,000 characters).' });
  await adapter.postMessage(byKey[t.app], t.ext_id, { type, body_text: text, author: req.agent.name }, { agent: req.agent.email, idem: String(req.body.key || adapter.newKey()) });
  await sync.syncTicket(byKey[t.app], t.ext_id);
  await audit(req.agent.name, t.app, type === 'reply' ? 'Replied to user' : 'Added internal note', tid(t.app, t.ext_id));
  res.json({ ok: true });
}));

api.patch('/tickets/:id', A.canWrite, ah(async (req, res) => {
  const t = await loadTicket(req, res); if (!t) return;
  const body = {};
  for (const k of ['status', 'priority']) if (req.body[k] !== undefined) body[k] = String(req.body[k]);
  if (req.body.assignee !== undefined) body.assignee = req.body.assignee ? String(req.body.assignee) : null;
  if (!Object.keys(body).length) return res.status(400).json({ error: 'Nothing to change.' });
  await adapter.patchTicket(byKey[t.app], t.ext_id, body, { agent: req.agent.email });
  await sync.syncTicket(byKey[t.app], t.ext_id);
  await audit(req.agent.name, t.app, `Updated ticket (${Object.entries(body).map(([k, v]) => `${k}: ${v ?? 'none'}`).join(', ')})`, tid(t.app, t.ext_id));
  res.json({ ok: true });
}));

api.post('/tickets/:id/unread', A.canWrite, async (req, res) => { const t = await loadTicket(req, res); if (!t) return; await run('UPDATE tickets SET unread = 1 WHERE app = ? AND ext_id = ?', t.app, t.ext_id); res.json({ ok: true }); });

// ---------- users ----------
api.get('/users', async (req, res) => {
  const scope = A.scopeApps(req.agent); const where = [], args = [];
  if (scope) { where.push(`u.app IN (${scope.map(() => '?').join(',') || "''"})`); args.push(...scope); }
  if (req.query.q) { const like = `%${String(req.query.q).toLowerCase().slice(0, 80)}%`; where.push('(LOWER(u.name) LIKE ? OR LOWER(u.email) LIKE ?)'); args.push(like, like); }
  const rows = await all(`SELECT u.*, (SELECT COUNT(*) FROM tickets t WHERE t.app = u.app AND (t.user_ext_id = u.ext_id OR u.aliases LIKE '%"' || t.user_ext_id || '"%')) AS ticket_count
    FROM users u ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY u.name LIMIT 300`, ...args);
  res.json({ users: rows.map((u) => Object.assign(shapeUser(u), { ticketCount: u.ticket_count })) });
});
api.post('/users/:id/actions', A.canWrite, ah(async (req, res) => {
  const i = req.params.id.indexOf(':'); const app = req.params.id.slice(0, i), ext = req.params.id.slice(i + 1);
  if (!byKey[app] || !A.canSeeApp(req.agent, app)) return res.status(404).json({ error: 'User not found.' });
  const action = String(req.body.action || '');
  if (!['resend_verification', 'send_password_reset'].includes(action)) return res.status(400).json({ error: 'Unknown action.' });
  await adapter.userAction(byKey[app], ext, { action }, { agent: req.agent.email, idem: adapter.newKey() });
  await audit(req.agent.name, app, `User action: ${action.replace(/_/g, ' ')}`, `${app}:${ext}`);
  res.json({ ok: true });
}));

// Phase B: billing, activity (digital footprint) and app-specific sections. Read live from the app on each
// request, never stored. Every view is written to the audit log, as the spec promises the app teams.
const PB_CACHE = new Map();
const PB = {
  billing: { cap: 'billing', label: 'billing', load: async (a, id) => { const [summary, events] = await Promise.all([adapter.getBilling(a, id), adapter.getBillingEvents(a, id).catch(() => null)]); return { summary, events: events || [], eventsError: events === null }; } },
  activity: { cap: 'activity', label: 'activity history', load: async (a, id) => ({ events: await adapter.getActivity(a, id) }) },
  sections: { cap: 'sections', label: 'app sections', load: async (a, id) => ({ sections: await adapter.getSections(a, id) }) }
};
for (const [path, def] of Object.entries(PB)) {
  api.get(`/users/:id/${path}`, ah(async (req, res) => {
    const i = req.params.id.indexOf(':'); const app = req.params.id.slice(0, i); let ext = req.params.id.slice(i + 1);
    if (!byKey[app] || !A.canSeeApp(req.agent, app)) return res.status(404).json({ error: 'User not found.' });
    const h = await get('SELECT capabilities FROM app_health WHERE app = ?', app);
    const caps = h ? capList(h.capabilities) : null;
    if (caps && !caps.includes(def.cap)) return res.json({ available: false, reason: `${byKey[app].name} does not offer ${def.label} through its API yet.` });
    // a short in-memory cache (30 s) so clicking back and forth between tabs is instant; ?refresh=1 skips it
    const ck = `${app}:${ext}:${path}`, hit = PB_CACHE.get(ck);
    let data = hit && Date.now() - hit.at < 30000 && !req.query.refresh ? hit.data : null;
    if (!data) {
      const al = await get('SELECT ext_id FROM users WHERE app = ? AND aliases LIKE ?', app, `%${JSON.stringify(String(ext))}%`);
      if (al) ext = String(al.ext_id);
      try { data = await def.load(byKey[app], ext); }
      catch (e) { // the id on this ticket may differ from the one the app uses now (same person, older ticket): find it by email and retry
        if (e.status !== 404) throw e;
        const em = (await get('SELECT email FROM users WHERE app = ? AND ext_id = ?', app, ext))?.email || (await get('SELECT user_email AS email FROM tickets WHERE app = ? AND user_ext_id = ? AND user_email IS NOT NULL LIMIT 1', app, ext))?.email;
        const real = em ? await sync.resolveUserId(byKey[app], ext, em) : null;
        if (!real || String(real) === String(ext)) throw e;
        data = await def.load(byKey[app], real);
      }
      PB_CACHE.set(ck, { at: Date.now(), data }); if (PB_CACHE.size > 500) PB_CACHE.delete(PB_CACHE.keys().next().value); }
    await audit(req.agent.name, app, `Viewed ${def.label}`, `${app}:${ext}`);
    res.json(Object.assign({ available: true }, data));
  }));
}

// ---------- apps ----------
api.get('/apps', async (req, res) => res.json({ apps: await appsView(req.agent) }));
const viewOne = async (req, key) => (await appsView(req.agent)).find((x) => x.key === key);
api.post('/apps', A.adminOnly, ah(async (req, res) => {
  let r;
  try { r = await appsStore.add(req.body || {}); } catch (e) { return res.status(400).json({ error: e.message }); }
  const k = r.app.key;
  const c = await getSetting('contacts', {}); const p = String(req.body.contactPrimary || '').trim(), b = String(req.body.contactBackup || '').trim();
  const okMail = (x) => !x || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x);
  if (okMail(p) && okMail(b) && (p || b)) { c[k] = { p, b }; await setSetting('contacts', c); }
  await audit(req.agent.name, k, `Added application ${r.app.name}`);
  await sync.checkHealth(r.app);
  const health = await get('SELECT * FROM app_health WHERE app = ?', k);
  sync.syncApp(r.app, { full: true }).catch((e) => console.warn(`[sync ${k}] ${e.message}`));
  res.json({ app: await viewOne(req, k), webhookSecret: r.webhookSecret, webhookUrl: `${env.PUBLIC_URL}/webhooks/${k}`, reachable: !!health?.ok, error: health?.error || null });
}));
api.patch('/apps/:key', A.adminOnly, ah(async (req, res) => {
  if (!byKey[req.params.key]) return res.status(404).json({ error: 'Unknown app.' });
  const f = Object.assign({}, req.body);
  if (req.body.regenerateSecret) f.newSecret = ' ';
  let r; try { r = await appsStore.update(req.params.key, f); } catch (e) { return res.status(400).json({ error: e.message }); }
  await audit(req.agent.name, req.params.key, `Changed application settings${f.apiKey ? ' (API key replaced)' : ''}${f.newSecret ? ' (webhook secret regenerated)' : ''}`);
  if (r.app.enabled) { await sync.checkHealth(r.app); if (f.apiKey || f.baseUrl || f.enabled) sync.syncApp(r.app, { full: true }).catch((e) => console.warn(`[sync ${r.app.key}] ${e.message}`)); }
  res.json({ app: await viewOne(req, req.params.key), webhookSecret: r.webhookSecret });
}));
api.get('/apps/:key/secret', A.adminOnly, async (req, res) => {
  const a = byKey[req.params.key]; if (!a) return res.status(404).json({ error: 'Unknown app.' });
  await audit(req.agent.name, a.key, 'Viewed webhook secret'); res.json({ webhookSecret: a.webhookSecret, webhookUrl: `${env.PUBLIC_URL}/webhooks/${a.key}` });
});
api.delete('/apps/:key', A.adminOnly, async (req, res) => {
  const a = byKey[req.params.key]; if (!a) return res.status(404).json({ error: 'Unknown app.' });
  await appsStore.remove(a.key); await audit(req.agent.name, '', `Removed application ${a.name} and its cached tickets`); res.json({ ok: true });
});
api.post('/apps/demo/remove', A.adminOnly, async (req, res) => {
  const demo = APPS.filter((a) => a.mock).map((a) => a.key); for (const k of demo) await appsStore.remove(k);
  await audit(req.agent.name, '', `Removed ${demo.length} demo applications`); res.json({ removed: demo.length });
});
api.post('/apps/:key/sync', A.canWrite, ah(async (req, res) => {
  const a = byKey[req.params.key]; if (!a) return res.status(404).json({ error: 'Unknown app.' });
  await sync.checkHealth(a);
  try { const n = await sync.syncApp(a, { full: true }); res.json({ synced: n, apps: (await appsView(req.agent)).filter((x) => x.key === a.key) }); }
  catch (e) { res.status(502).json({ error: e.message }); }
}));
api.post('/apps/:key/test', A.adminOnly, ah(async (req, res) => {
  const a = byKey[req.params.key]; if (!a) return res.status(404).json({ error: 'Unknown app.' });
  await sync.checkHealth(a); res.json({ apps: (await appsView(req.agent)).filter((x) => x.key === a.key) });
}));
api.post('/sync', A.canWrite, ah(async (req, res) => { const r = await sync.syncAll(); res.json({ result: r, apps: await appsView(req.agent) }); }));

// ---------- escalations ----------
api.get('/escalations', async (req, res) => {
  const rows = (await all('SELECT * FROM escalations ORDER BY raised_at DESC LIMIT 300')).filter((r) => A.canSeeApp(req.agent, r.app));
  res.json({ escalations: rows.map(esc.shape) });
});
api.post('/escalations/preview', A.canWrite, async (req, res) => {
  const { app } = splitId(String(req.body.ticketId || ''));
  if (!byKey[app] || !A.canSeeApp(req.agent, app)) return res.status(404).json({ error: 'Ticket not found.' });
  res.json(await esc.preview(req.body, req.agent));
});
api.post('/escalations', A.canWrite, ah(async (req, res) => {
  const { app } = splitId(String(req.body.ticketId || ''));
  if (!byKey[app] || !A.canSeeApp(req.agent, app)) return res.status(404).json({ error: 'Ticket not found.' });
  const r = await esc.create(req.body, req.agent);
  r.errors ? res.status(400).json({ error: r.errors.join(' '), errors: r.errors }) : res.json(r);
}));
async function loadEsc(req, res) {
  const r = await get('SELECT * FROM escalations WHERE id = ?', req.params.id);
  if (!r || !A.canSeeApp(req.agent, r.app)) { res.status(404).json({ error: 'Escalation not found.' }); return null; }
  return r;
}
api.patch('/escalations/:id', A.canWrite, ah(async (req, res) => {
  const r = await loadEsc(req, res); if (!r) return;
  await esc.setStatus(r, String(req.body.status), req.agent.name, String(req.body.note || '').slice(0, 500));
  res.json({ escalation: esc.shape(await get('SELECT * FROM escalations WHERE id = ?', r.id)) });
}));
api.post('/escalations/:id/remind', A.canWrite, ah(async (req, res) => {
  const r = await loadEsc(req, res); if (!r) return;
  if (r.status === 'resolved') return res.status(400).json({ error: 'This escalation is already resolved.' });
  const status = await esc.remind(r, req.agent.name, false);
  res.json({ status, escalation: esc.shape(await get('SELECT * FROM escalations WHERE id = ?', r.id)) });
}));

// ---------- settings, team, audit, outbox ----------
api.put('/settings', A.adminOnly, async (req, res) => {
  const contacts = {};
  for (const [k, v] of Object.entries(req.body.contacts || {})) {
    if (!byKey[k]) continue;
    const ok = (x) => !x || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x);
    if (!ok(v.p) || !ok(v.b)) return res.status(400).json({ error: `Check the email addresses for ${byKey[k].name}.` });
    contacts[k] = { p: String(v.p || '').trim(), b: String(v.b || '').trim() };
  }
  await setSetting('contacts', contacts); await setSetting('remind', req.body.remind !== false);
  await audit(req.agent.name, '', 'Changed escalation contacts and reminder settings');
  res.json({ settings: { contacts, remind: req.body.remind !== false } });
});
api.get('/team', A.adminOnly, async (req, res) => res.json({ team: (await all('SELECT id, email, name, role, apps, active, last_login FROM agents ORDER BY id')).map((a) => Object.assign(A.shapeAgent(a), { active: !!a.active, lastLogin: a.last_login })) }));
api.post('/team', A.adminOnly, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), name = String(req.body.name || '').trim().slice(0, 60);
  const role = ['admin', 'agent', 'viewer'].includes(req.body.role) ? req.body.role : 'agent';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name) return res.status(400).json({ error: 'Enter a name and a valid email.' });
  if (await get('SELECT 1 FROM agents WHERE email = ?', email)) return res.status(400).json({ error: 'That email already has an account.' });
  const apps = Array.isArray(req.body.apps) && req.body.apps.length ? req.body.apps.filter((k) => byKey[k]).join(',') : '*';
  const temp = crypto.randomBytes(6).toString('base64url');
  await run('INSERT INTO agents (email,name,role,apps,pass_hash,active,created_at) VALUES (?,?,?,?,?,1,?)', email, name, role, apps || '*', A.hashPassword(temp), new Date().toISOString());
  await audit(req.agent.name, '', `Added team member ${email} (${role})`);
  res.json({ tempPassword: temp });
});
api.patch('/team/:id', A.adminOnly, async (req, res) => {
  const a = await get('SELECT * FROM agents WHERE id = ?', Number(req.params.id)); if (!a) return res.status(404).json({ error: 'Not found.' });
  if (a.id === req.agent.id && (req.body.active === false || (req.body.role && req.body.role !== 'admin'))) return res.status(400).json({ error: 'You cannot lock yourself out.' });
  if (req.body.role && ['admin', 'agent', 'viewer'].includes(req.body.role)) await run('UPDATE agents SET role = ? WHERE id = ?', req.body.role, a.id);
  if (req.body.active !== undefined) { await run('UPDATE agents SET active = ? WHERE id = ?', req.body.active ? 1 : 0, a.id); if (!req.body.active) await run('DELETE FROM sessions WHERE agent_id = ?', a.id); }
  if (Array.isArray(req.body.apps)) await run('UPDATE agents SET apps = ? WHERE id = ?', req.body.apps.filter((k) => byKey[k]).join(',') || '*', a.id);
  if (typeof req.body.name === 'string' && req.body.name.trim()) await run('UPDATE agents SET name = ? WHERE id = ?', req.body.name.trim().slice(0, 60), a.id);
  let temp = null;
  if (req.body.resetPassword) { temp = crypto.randomBytes(6).toString('base64url'); await run('UPDATE agents SET pass_hash = ? WHERE id = ?', A.hashPassword(temp), a.id); await run('DELETE FROM sessions WHERE agent_id = ?', a.id); }
  await audit(req.agent.name, '', `Changed team member ${a.email}`);
  res.json({ ok: true, tempPassword: temp });
});
api.post('/password', async (req, res) => {
  const a = await get('SELECT * FROM agents WHERE id = ?', req.agent.id);
  if (!A.checkPassword(String(req.body.current || ''), a.pass_hash)) return res.status(400).json({ error: 'Current password is not right.' });
  const n = String(req.body.next || ''); if (n.length < 10) return res.status(400).json({ error: 'Use at least 10 characters.' });
  await run('UPDATE agents SET pass_hash = ? WHERE id = ?', A.hashPassword(n), a.id); await audit(a.name, '', 'Changed own password'); res.json({ ok: true });
});
api.get('/audit', async (req, res) => {
  const scope = A.scopeApps(req.agent);
  const rows = (await all('SELECT * FROM audit ORDER BY id DESC LIMIT 300')).filter((r) => !r.app || !scope || scope.includes(r.app));
  res.json({ audit: rows.map((r) => ({ id: r.id, at: r.at, who: r.who, app: r.app, action: r.action, ref: r.ref })) });
});
api.get('/outbox', A.adminOnly, async (req, res) => res.json({ emails: await all('SELECT * FROM outbox ORDER BY id DESC LIMIT 100') }));

// ---------- development helpers (pretend apps only) ----------
api.post('/dev/simulate/:app', A.canWrite, ah(async (req, res) => {
  const a = byKey[req.params.app]; if (!a?.mock) return res.status(400).json({ error: 'Only pretend apps can simulate tickets.' });
  const r = await fetch(`http://127.0.0.1:${env.MOCK_PORT}/mock/${a.key}/simulate`, { method: 'POST' }); res.status(r.status).json(await r.json());
}));
api.post('/dev/user-reply/:id', A.canWrite, ah(async (req, res) => {
  const t = await loadTicket(req, res); if (!t) return; const a = byKey[t.app]; if (!a.mock) return res.status(400).json({ error: 'Only pretend apps can simulate replies.' });
  const r = await fetch(`http://127.0.0.1:${env.MOCK_PORT}/mock/${a.key}/tickets/${t.ext_id}/user-reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: req.body.text }) });
  res.status(r.status).json(await r.json());
}));

// ---------- webhooks from the apps (signed, no login) ----------
webhooks.post('/:app', async (req, res) => {
  const a = byKey[req.params.app];
  if (!a || !a.webhookSecret) return res.status(404).end();
  const want = crypto.createHmac('sha256', a.webhookSecret).update(req.rawBody || '').digest('hex');
  const got = String(req.get('X-Signature') || '').replace(/^sha256=/, '');
  if (want.length !== got.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got))) return res.status(401).json({ error: 'Bad signature' });
  res.status(202).json({ ok: true });
  try {
    await run(`INSERT INTO app_health (app, last_webhook_at) VALUES (?,?) ON CONFLICT(app) DO UPDATE SET last_webhook_at = excluded.last_webhook_at`, a.key, new Date().toISOString());
    const { event, ticket_id } = req.body || {};
    if (['ticket.created', 'ticket.updated', 'message.created'].includes(event) && ticket_id) await sync.syncTicket(a, String(ticket_id));
    if (event === 'user.deleted' && req.body.user_id) {
      // Spec v4: the Nexus removes everything it holds about the person. Escalation records and the audit log stay,
      // because they hold ticket numbers and staff actions, not the person's messages.
      const uid = String(req.body.user_id);
      const ts = await all('SELECT ext_id FROM tickets WHERE app = ? AND user_ext_id = ?', a.key, uid);
      for (const t of ts) await run('DELETE FROM messages WHERE app = ? AND ext_id = ?', a.key, t.ext_id);
      await run('DELETE FROM tickets WHERE app = ? AND user_ext_id = ?', a.key, uid);
      await run('DELETE FROM users WHERE app = ? AND ext_id = ?', a.key, uid);
      await audit('Nexus (automatic)', a.key, `Removed a deleted user and ${ts.length} ticket(s) from the Nexus, as the app reported`, `${a.key}:${uid}`);
    }
  } catch (e) { console.warn(`[webhook ${a.key}] ${e.message}`); }
});

module.exports = { api, webhooks };
