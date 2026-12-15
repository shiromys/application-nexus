'use strict';
// The ONLY place that talks to an app. It speaks the Support API from the integration spec,
// so a pretend app and a real app look identical to the rest of the Nexus.
const crypto = require('crypto');

const stats = {};            // per-app counters since the server started
const TIMEOUT_MS = 8000;

class AppError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}


// Real apps rarely match the spec word for word. These helpers accept the common alternative field names
// and turn everything into the shape the Nexus uses internally.
const pick = (o, ...keys) => { for (const k of keys) if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return undefined; };
const MSG_TYPE = { user: 'user', customer: 'user', inbound: 'user', contact: 'user', visitor: 'user', agent: 'agent', admin: 'agent', staff: 'agent', support: 'agent', outbound: 'agent', reply: 'agent', note: 'note', internal: 'note' };
function normMessage(m, i) {
  const rawType = String(pick(m, 'type', 'sender_type', 'sender', 'role', 'direction', 'from') || 'user').toLowerCase();
  return { id: String(pick(m, 'id', 'message_id', '_id') ?? i), type: ['user', 'agent', 'reply', 'note'].includes(rawType) ? rawType : (MSG_TYPE[rawType] || 'user'), author: pick(m, 'author', 'author_name', 'name', 'sender_name') || '',
    body_text: pick(m, 'body_text', 'body', 'message', 'text', 'content') || '', attachments: pick(m, 'attachments') || [], created_at: pick(m, 'created_at', 'createdAt', 'created', 'timestamp', 'sent_at') };
}
function normTicket(t) {
  if (!t || typeof t !== 'object') return t;
  const id = pick(t, 'id', 'ticket_id', 'ticketId', 'ticket_number', 'number', 'ticket_no', 'reference', 'key', 'uuid', '_id');
  const msgs = pick(t, 'messages', 'conversation', 'thread', 'replies', 'comments');
  const created = pick(t, 'created_at', 'createdAt', 'created', 'opened_at');
  const out = { id: id === undefined ? undefined : String(id), subject: pick(t, 'subject', 'title', 'topic', 'category', 'type'), status: String(pick(t, 'status', 'state') || 'open').toLowerCase(),
    priority: String(pick(t, 'priority') || 'normal').toLowerCase(), channel: pick(t, 'channel', 'source'), user_id: pick(t, 'user_id', 'userId', 'customer_id', 'requester_id'),
    user_name: pick(t, 'user_name', 'userName', 'customer_name', 'requester_name', 'user_full_name'), user_email: pick(t, 'user_email', 'email', 'customer_email', 'requester_email', 'userEmail'), assignee: pick(t, 'assignee', 'assigned_to', 'assignee_email'),
    created_at: created, updated_at: pick(t, 'updated_at', 'updatedAt', 'updated', 'last_activity_at') || created };
  if (!['open', 'pending', 'resolved', 'closed'].includes(out.status)) out.status = ({ replied: 'pending', answered: 'pending', waiting: 'pending', solved: 'resolved', done: 'resolved', new: 'open' })[out.status] || 'open';
  if (!['low', 'normal', 'high', 'urgent'].includes(out.priority)) out.priority = 'normal';
  if (Array.isArray(msgs)) out.messages = msgs.map(normMessage);
  else if (pick(t, 'message', 'body', 'description', 'text')) out.messages = [normMessage({ body: pick(t, 'message', 'body', 'description', 'text'), created_at: created, type: 'user', author: pick(t, 'name', 'user_name', 'customer_name') }, 0)];
  return out;
}

async function call(app, method, path, { query, body, agent, idem } = {}) {
  if (!app.configured) throw new AppError(`${app.name} is not connected yet (add its address and API key on the Apps page)`, 0);
  const url = new URL(app.baseUrl.replace(/\/$/, '') + path);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  const headers = {
    Authorization: `Bearer ${app.apiKey}`,
    Accept: 'application/json',
    'X-Nexus-Agent': agent || 'nexus-system'
  };
  if (body) headers['Content-Type'] = 'application/json';
  if (idem) headers['Idempotency-Key'] = idem;
  const s = (stats[app.key] ||= { calls: 0, errors: 0 });
  s.calls++;
  const tStart = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal });
  } catch (e) {
    s.errors++;
    throw new AppError(e.name === 'AbortError' ? `${app.name} did not answer within ${TIMEOUT_MS / 1000}s` : `Cannot reach ${app.name}: ${e.cause?.code || e.message}`, 0);
  } finally { clearTimeout(timer); }
  const text = await res.text();
  s.totalMs = (s.totalMs || 0) + (Date.now() - tStart); s.timed = (s.timed || 0) + 1;
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    s.errors++;
    const where = `${method} ${url.origin}${url.pathname}`;
    const hint = res.status === 404 ? (data?.error?.message || data?.message ? ' The app has no record under this id.' : ' The app has no Support API at this address yet. Check the address, or ask its team to build the endpoints in the integration spec.')
      : res.status === 401 || res.status === 403 ? ' The app rejected the API key. Check the key and its permissions.'
      : data && !data.error && res.headers.get('content-type')?.includes('html') ? ' It returned a web page, not API data, so this address may be the admin website rather than the API.' : '';
    throw new AppError((data?.error?.message || `${app.name} answered ${res.status} for ${where}.`) + hint, res.status);
  }
  return data;
}

module.exports = {
  AppError, stats,
  health: (app) => call(app, 'GET', '/health'),
  listTickets: async (app, query) => {
    const d = await call(app, 'GET', '/tickets', { query });
    const items = Array.isArray(d) ? d : d?.items || d?.data || d?.tickets || d?.results;
    if (!Array.isArray(items)) throw new AppError(`${app.name} answered GET /tickets, but not with a list of tickets. Expected {"items":[...],"next_cursor":...}. It sent: ${JSON.stringify(d).slice(0, 160)}`, 0);
    return { items: items.map(normTicket), next_cursor: (Array.isArray(d) ? null : d?.next_cursor ?? d?.nextCursor ?? d?.cursor) || null };
  },
  // The ticket, with its messages. Apps put the messages in different places: inside the ticket, next to it
  // ({ticket:{...}, messages:[...]}), or only at /tickets/{id}/messages. Try each, and as a last resort show the preview line.
  getTicket: async (app, id) => {
    const d = await call(app, 'GET', `/tickets/${encodeURIComponent(id)}`);
    const base = (d && typeof d === 'object' && (d.ticket || d.data)) || d;
    const t = normTicket(base);
    if (!t) return t;
    t._keys = base && typeof base === 'object' ? Object.keys(base) : [];
    const toList = (v) => (Array.isArray(v) ? v : Array.isArray(v?.items) ? v.items : Array.isArray(v?.messages) ? v.messages : Array.isArray(v?.data) ? v.data : null);
    if (!t.messages || !t.messages.length) {
      const sib = d && d !== base ? toList(pick(d, 'messages', 'conversation', 'thread', 'replies', 'comments')) : null;
      if (sib && sib.length) t.messages = sib.map(normMessage);
    }
    if (!t.messages || !t.messages.length) {
      try { const r = await call(app, 'GET', `/tickets/${encodeURIComponent(id)}/messages`); const l = toList(r) || toList(pick(r || {}, 'messages', 'items', 'data')); if (l && l.length) t.messages = l.map(normMessage); } catch (e) { /* this app has no such endpoint */ }
    }
    if (!t.messages || !t.messages.length) {
      const pv = base && pick(base, 'last_message_preview', 'preview', 'snippet', 'last_message');
      if (pv) { t.messages = [normMessage({ body: typeof pv === 'object' ? pick(pv, 'body_text', 'body', 'text') : pv, created_at: t.created_at, type: 'user', author: '' }, 0)]; t.previewOnly = true; }
    }
    return t;
  },
  postMessage: (app, id, body, opts) => call(app, 'POST', `/tickets/${encodeURIComponent(id)}/messages`, { body, ...opts }),
  patchTicket: (app, id, body, opts) => call(app, 'PATCH', `/tickets/${encodeURIComponent(id)}`, { body, ...opts }),
  getUser: (app, id) => call(app, 'GET', `/users/${encodeURIComponent(id)}`),
  // Tolerant user lookup: by id; if the ticket carries an email instead of an id, or the id is not found, by email.
  getUserSmart: async (app, id, email) => {
    const byEmail = async (em) => {
      const d = await call(app, 'GET', '/users', { query: { email: em } });
      const list = Array.isArray(d) ? d : d?.items || d?.users || [];
      const hit = list.find((x) => String(x.email || '').toLowerCase() === String(em).toLowerCase()) || list[0];
      if (!hit) throw new AppError(`${app.name} has no user with the email ${em}`, 404);
      return hit;
    };
    if (String(id).includes('@')) return byEmail(id);
    try { return await call(app, 'GET', `/users/${encodeURIComponent(id)}`); }
    catch (e) { if (e.status === 404 && email) return byEmail(email); throw e; }
  },
  userAction: (app, id, body, opts) => call(app, 'POST', `/users/${encodeURIComponent(id)}/actions`, { body, ...opts }),
  // Phase B: read-only extras from spec v4. Read live on request, never stored in the Nexus.
  getBilling: (app, id) => call(app, 'GET', `/users/${encodeURIComponent(id)}/billing`),
  getBillingEvents: async (app, id) => { const d = await call(app, 'GET', `/users/${encodeURIComponent(id)}/billing/events`, { query: { limit: 50 } }); return Array.isArray(d) ? d : d?.items || []; },
  getActivity: async (app, id) => { const d = await call(app, 'GET', `/users/${encodeURIComponent(id)}/activity`, { query: { limit: 50 } }); return Array.isArray(d) ? d : d?.items || []; },
  getSections: async (app, id) => { const d = await call(app, 'GET', `/users/${encodeURIComponent(id)}/sections`); return Array.isArray(d) ? d : d?.sections || d?.items || []; },
  getManifest: (app) => call(app, 'GET', '/manifest'),
  getStatus: (app) => call(app, 'GET', '/status'),
  newKey: () => crypto.randomUUID()
};
