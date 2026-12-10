'use strict';
// Pretend apps for local development. Each app answers the same Support API a real app must offer,
// on http://127.0.0.1:4100/<app>/support/v1 . The Nexus cannot tell the difference.
// State is saved to data/mock-state.json so tickets survive restarts. `npm run reset` clears it.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const env = require('../env');
const DEMO = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'config', 'apps.json'), 'utf8')).filter((a) => a.enabled !== false);
const demoName = (k) => (DEMO.find((a) => a.key === k) || { name: k }).name;
const mockKey = (k) => `mock-key-${k}`, mockSecret = (k) => `mock-secret-${k}`;

const STATE_FILE = path.join(path.dirname(env.DB_FILE), 'mock-state.json');
const ALL_CAPS = ['tickets.list', 'tickets.get', 'messages.create', 'tickets.update', 'users.get', 'users.search', 'users.tickets', 'health', 'users.actions', 'users.activity'];
// What each pretend app does NOT offer yet (so the Apps page shows realistic gaps).
const MISSING = { ira: [], rba: ['users.activity'], rev: [], sla: ['users.activity'], ios: ['users.actions', 'users.activity'], chw: ['users.actions', 'users.activity'], ach: [], blm: ['users.search', 'users.activity'] };
const SLOW = { ios: 1100 }; // artificial health-check delay in ms

const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

const USERS = [
  ['u1', 'ira', 'Priya Nair', 'priya.n@gmail.com', 'Pro', 'active', 420, 2],
  ['u2', 'ira', 'Marcus Webb', 'marcus.w@outlook.com', 'Free', 'active', 90, 400],
  ['u3', 'rba', 'Elena Rossi', 'elena.rossi@proton.me', 'Growth', 'active', 300, 55],
  ['u4', 'rba', 'Tom Okafor', 'tom@okaforsearch.com', 'Starter', 'active', 210, 1500],
  ['u5', 'rev', 'Dana Whitfield', 'dana@brightleaf.io', 'Business', 'active', 640, 190],
  ['u6', 'rev', 'Hiro Tanaka', 'hiro@kitelabs.co', 'Trial', 'trial', 6, 35],
  ['u7', 'sla', 'Samuel Reyes', 'sreyes@reyeslaw.com', 'Firm', 'active', 510, 130],
  ['u8', 'sla', 'Anika Shah', 'anika@northwind-legal.com', 'Team', 'active', 280, 3000],
  ['u9', 'ios', 'Chloe Bennett', 'chloe.b@gmail.com', 'Pro', 'active', 150, 260],
  ['u10', 'ios', 'Raj Patel', 'raj.patel@yahoo.com', 'Free', 'active', 70, 2000],
  ['u11', 'chw', 'Lena Fischer', 'lena@cartwise.com', 'Growth', 'active', 330, 420],
  ['u12', 'ach', 'Jordan Ellis', 'jordan.e@gmail.com', 'Annual', 'active', 400, 75],
  ['u13', 'ach', 'Mei Lin', 'mei.lin@outlook.com', 'Monthly', 'active', 40, 640],
  ['u14', 'blm', 'Karen Doyle', 'kdoyle@riverbendtraining.org', 'Org plan', 'active', 700, 25],
  ['u15', 'blm', 'Omar Haddad', 'omar@haddadacademy.com', 'Org plan', 'active', 365, 900]
];
// [app, user, subject, status, priority, channel, assignee, [[type, minutesAgo, text, attachments?]]]
const TICKETS = [
  ['rev', 'u5', 'Bulk validation stuck at 62%', 'open', 'high', 'email', null, [['user', 190, 'Our 48k-row list has been stuck at 62% since this morning. Credits were already deducted. Can you check the job?']]],
  ['rev', 'u6', 'Does the trial include API access?', 'open', 'normal', 'in_app', null, [['user', 35, "Hi, I'm evaluating Revalidate for our signup form. Does the free trial include API access, or only the web uploader?"]]],
  ['ira', 'u1', 'Resume export has broken formatting', 'open', 'normal', 'email', 'agent@nexus.local', [
    ['user', 95, 'The PDF export puts my skills section on a second page and the fonts look different from the preview.', [{ name: 'resume-export.pdf', size: '182 KB' }, { name: 'preview.png', size: '64 KB' }]],
    ['note', 80, 'Reproduced in Chrome. Template v3 is missing the font fallback. Sent to the dev team.'],
    ['reply', 70, 'Thanks Priya, we have reproduced this and a fix is on the way. In the meantime, the Classic template exports correctly.'],
    ['user', 12, 'Classic works, thank you. I would still like the new template fixed when you can.']]],
  ['ira', 'u2', 'Delete my account and data', 'open', 'normal', 'in_app', null, [['user', 400, 'Please delete my account and all data connected to it.']]],
  ['rba', 'u3', 'Day 2 drip email did not send', 'open', 'urgent', 'email', 'agent@nexus.local', [['user', 55, 'My Day 2 email in the Product Managers campaign never went out to 140 recipients. Day 1 was fine.']]],
  ['rba', 'u4', 'Invoice for last month', 'pending', 'low', 'form', null, [['user', 1500, "Can I get an invoice for last month's charge with our company name on it?"], ['reply', 1380, 'Done, the invoice is in your inbox now. Please confirm the company name is right.']]],
  ['sla', 'u7', 'Contract summary missed the indemnity clause', 'open', 'high', 'email', 'ravi@nexus.local', [['user', 130, 'The summary of the vendor agreement skipped clause 14 (indemnification). That is the part my client cares about most.']]],
  ['sla', 'u8', 'Add a team member', 'resolved', 'low', 'in_app', null, [['user', 3000, 'How do I add a paralegal to our team plan?'], ['reply', 2900, 'Go to Settings, then Team, then Invite. Seats are billed pro rata.'], ['user', 2850, 'Found it, thanks.']]],
  ['ios', 'u9', 'Mock interview audio not recording on Android', 'open', 'high', 'in_app', null, [['user', 260, 'On my Pixel the mic permission is granted but the mock interview shows 0 seconds recorded.']]],
  ['ios', 'u10', 'Feedback score seems off', 'pending', 'normal', 'email', 'agent@nexus.local', [['user', 2000, 'I got 42 out of 100 on an answer I thought was strong. Can someone explain the scoring?'], ['reply', 1900, 'Happy to look. Could you share the session link so we can check the transcript?']]],
  ['chw', 'u11', 'Churn scores changed after CSV import', 'open', 'normal', 'email', null, [['user', 420, 'After importing last week\'s customer file, 60 accounts moved from low to high risk. Is that expected?']]],
  ['ach', 'u12', 'Certificate not issued after finishing the course', 'open', 'high', 'in_app', null, [['user', 75, 'I finished Prompt Engineering Basics at 100% but no certificate appears in my profile.']]],
  ['ach', 'u13', 'Refund request', 'open', 'normal', 'email', null, [['user', 640, 'I subscribed by mistake yesterday. Can I get a refund for the monthly plan?']]],
  ['blm', 'u14', 'Learners cannot sign in with SSO', 'open', 'urgent', 'email', 'ravi@nexus.local', [['user', 25, 'Since this morning about 30 of our learners get an error after the SSO redirect. Training starts at 2 PM.']]],
  ['blm', 'u15', 'Bulk enrol CSV rejected', 'pending', 'normal', 'form', 'agent@nexus.local', [['user', 900, "Your bulk enrol page says 'invalid row 14' but I cannot see the problem."], ['reply', 700, 'Row 14 has a trailing space in the email address. Please remove it and upload again.']]],
  ['ach', 'u12', 'Course video keeps buffering', 'resolved', 'low', 'in_app', null, [['user', 5000, 'Videos buffer every few seconds.'], ['reply', 4900, 'We changed the video host for your region. Please refresh and try again.'], ['user', 4800, 'Fixed, thanks!']]],
  ['rev', 'u5', 'Credits top-up not visible', 'resolved', 'normal', 'email', null, [['user', 4000, 'I bought 50k credits but the balance did not change.'], ['reply', 3950, 'Credits were delayed by a payment check. They are on your account now.']]],
  ['ira', 'u1', 'Update billing address', 'resolved', 'low', 'form', null, [['user', 6000, 'Please change my billing address to the one on the attached form.'], ['reply', 5900, 'Updated. Your next invoice will use the new address.']]]
];

function seedState() {
  const st = { seq: 1000, idem: {}, apps: {} };
  for (const a of DEMO) st.apps[a.key] = { users: {}, tickets: [] };
  for (const [id, app, name, email, plan, status, createdDaysAgo, lastMin] of USERS) {
    st.apps[app].users[id] = { id, name, email, plan, account_status: status, created_at: ago(createdDaysAgo * 1440), last_active_at: ago(lastMin),
      admin_url: `https://admin.${slug(demoName(app))}.example/users/${id}` };
  }
  for (const [app, uid, subject, status, priority, channel, assignee, msgs] of TICKETS) {
    const id = String(st.seq++);
    const messages = msgs.map(([type, m, text, att], j) => ({
      id: `${id}-m${j}`, ticket_id: id, type, body_text: text, attachments: att || [], created_at: ago(m),
      author: type === 'user' ? st.apps[app].users[uid].name : 'Support Agent'
    }));
    st.apps[app].tickets.push({ id, subject, status, priority, channel, user_id: uid, user_email: st.apps[app].users[uid].email, assignee,
      created_at: messages[0].created_at, updated_at: messages[messages.length - 1].created_at, messages });
  }
  return st;
}

let state;
try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { state = seedState(); }
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(state)); }, 200);
}

const err = (res, status, code, message) => res.status(status).json({ error: { code, message } });
const has = (app, cap) => !(MISSING[app] || []).includes(cap);
const publicTicket = (t) => ({
  id: t.id, subject: t.subject, status: t.status, priority: t.priority, channel: t.channel, user_id: t.user_id,
  user_email: t.user_email, assignee: t.assignee, created_at: t.created_at, updated_at: t.updated_at,
  last_message_preview: (t.messages[t.messages.length - 1]?.body_text || '').slice(0, 200)
});

async function sendWebhook(appKey, event, ticketId) {
  const body = JSON.stringify({ event, app: appKey, ticket_id: ticketId, at: new Date().toISOString() });
  const sig = crypto.createHmac('sha256', mockSecret(appKey)).update(body).digest('hex');
  try {
    await fetch(`http://127.0.0.1:${env.PORT}/webhooks/${appKey}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature': sig }, body });
  } catch (e) { console.warn(`[mock ${appKey}] webhook not delivered: ${e.cause?.code || e.message}`); }
}

function start() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  // --- developer helpers (not part of the Support API) ---
  const POOL = [
    ['Cannot upload my old resume', 'in_app', 'The upload spinner never finishes for my .docx file.'],
    ['Unsubscribe link goes to a 404', 'email', 'Recipients of my campaign say the unsubscribe link is broken.'],
    ['Export summary to Word', 'in_app', 'Is there a way to export a summary as a Word file?'],
    ['Quiz results missing for one class', 'email', 'Quiz scores for the Tuesday cohort are not showing in the gradebook.'],
    ['Login emails not arriving', 'email', 'Several of our users never receive the sign-in email.']
  ];
  app.post('/mock/:app/simulate', async (req, res) => {
    const st = state.apps[req.params.app]; if (!st) return err(res, 404, 'not_found', 'Unknown app');
    const [subject, channel, text] = POOL[Math.floor(Math.random() * POOL.length)];
    const u = Object.values(st.users)[Math.floor(Math.random() * Object.keys(st.users).length)];
    const id = String(state.seq++), now = new Date().toISOString();
    st.tickets.push({ id, subject, status: 'open', priority: 'normal', channel, user_id: u.id, user_email: u.email, assignee: null, created_at: now, updated_at: now,
      messages: [{ id: `${id}-m0`, ticket_id: id, type: 'user', author: u.name, body_text: text, attachments: [], created_at: now }] });
    save(); await sendWebhook(req.params.app, 'ticket.created', id);
    res.json({ ok: true, id, subject });
  });
  app.post('/mock/:app/tickets/:id/user-reply', async (req, res) => {
    const st = state.apps[req.params.app]; const t = st?.tickets.find((x) => x.id === req.params.id);
    if (!t) return err(res, 404, 'not_found', 'Unknown ticket');
    const now = new Date().toISOString();
    t.messages.push({ id: `${t.id}-m${t.messages.length}`, ticket_id: t.id, type: 'user', author: st.users[t.user_id].name, body_text: String(req.body.text || 'Thanks, any update?'), attachments: [], created_at: now });
    t.status = 'open'; t.updated_at = now; save(); await sendWebhook(req.params.app, 'message.created', t.id);
    res.json({ ok: true });
  });

  // --- the Support API from the integration spec ---
  const r = express.Router({ mergeParams: true });
  r.use((req, res, next) => {
    const k = req.params.app;
    if (!state.apps[k]) return err(res, 404, 'not_found', 'Unknown app');
    if (req.headers.authorization !== `Bearer ${mockKey(k)}`) return err(res, 401, 'unauthorized', 'Invalid API key');
    req.st = state.apps[k]; req.appKey = k; next();
  });
  const need = (cap) => (req, res, next) => (has(req.appKey, cap) ? next() : err(res, 404, 'not_found', 'This app does not offer that yet'));

  r.get('/health', async (req, res) => {
    if (SLOW[req.appKey]) await new Promise((ok) => setTimeout(ok, SLOW[req.appKey]));
    res.json({ status: 'ok', version: '1', app: demoName(req.appKey), capabilities: ALL_CAPS.filter((c) => has(req.appKey, c)) });
  });
  r.get('/tickets', need('tickets.list'), (req, res) => {
    let list = req.st.tickets.slice();
    const { status, assignee, updated_since, q } = req.query;
    if (status) list = list.filter((t) => t.status === status);
    if (assignee) list = list.filter((t) => t.assignee === assignee);
    if (updated_since) list = list.filter((t) => t.updated_at > updated_since);
    if (q) list = list.filter((t) => (t.subject + ' ' + t.messages.map((m) => m.body_text).join(' ')).toLowerCase().includes(String(q).toLowerCase()));
    list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const start = parseInt(req.query.cursor, 10) || 0;
    const page = list.slice(start, start + limit);
    res.json({ items: page.map(publicTicket), next_cursor: start + limit < list.length ? String(start + limit) : null });
  });
  r.get('/tickets/:id', need('tickets.get'), (req, res) => {
    const t = req.st.tickets.find((x) => x.id === req.params.id);
    return t ? res.json(Object.assign(publicTicket(t), { messages: t.messages })) : err(res, 404, 'not_found', 'Ticket not found');
  });
  r.post('/tickets/:id/messages', need('messages.create'), (req, res) => {
    const t = req.st.tickets.find((x) => x.id === req.params.id);
    if (!t) return err(res, 404, 'not_found', 'Ticket not found');
    const idem = req.headers['idempotency-key'];
    if (idem && state.idem[idem]) return res.status(200).json(t.messages.find((m) => m.id === state.idem[idem]));
    const { type, body_text, author } = req.body || {};
    if (!['reply', 'note'].includes(type)) return err(res, 400, 'validation_failed', 'type must be reply or note');
    if (typeof body_text !== 'string' || !body_text.trim() || body_text.length > 10000) return err(res, 400, 'validation_failed', 'body_text is required (max 10000 characters)');
    const now = new Date().toISOString();
    const m = { id: `${t.id}-m${t.messages.length}`, ticket_id: t.id, type, author: String(author || req.headers['x-nexus-agent'] || 'Support').slice(0, 80), body_text: body_text.trim(), attachments: [], created_at: now };
    t.messages.push(m); t.updated_at = now;
    if (type === 'reply') {
      if (t.status === 'open') t.status = 'pending';
      console.log(`[mock ${req.appKey}] would email ${t.user_email}: "${m.body_text.slice(0, 60)}"`);
    }
    if (idem) state.idem[idem] = m.id;
    save(); res.status(201).json(m);
  });
  r.patch('/tickets/:id', need('tickets.update'), (req, res) => {
    const t = req.st.tickets.find((x) => x.id === req.params.id);
    if (!t) return err(res, 404, 'not_found', 'Ticket not found');
    const { status, priority, assignee } = req.body || {};
    if (status !== undefined) { if (!['open', 'pending', 'resolved', 'closed'].includes(status)) return err(res, 400, 'validation_failed', 'bad status'); t.status = status; }
    if (priority !== undefined) { if (!['low', 'normal', 'high', 'urgent'].includes(priority)) return err(res, 400, 'validation_failed', 'bad priority'); t.priority = priority; }
    if (assignee !== undefined) t.assignee = assignee || null;
    t.updated_at = new Date().toISOString(); save(); res.json(publicTicket(t));
  });
  r.get('/users', need('users.search'), (req, res) => {
    const q = String(req.query.q || req.query.email || '').toLowerCase();
    res.json({ items: Object.values(req.st.users).filter((u) => !q || (u.name + ' ' + u.email).toLowerCase().includes(q)), next_cursor: null });
  });
  r.get('/users/:id', need('users.get'), (req, res) => (req.st.users[req.params.id] ? res.json(req.st.users[req.params.id]) : err(res, 404, 'not_found', 'User not found')));
  r.get('/users/:id/tickets', need('users.tickets'), (req, res) => res.json({ items: req.st.tickets.filter((t) => t.user_id === req.params.id).map(publicTicket), next_cursor: null }));
  r.post('/users/:id/actions', need('users.actions'), (req, res) => {
    const u = req.st.users[req.params.id]; if (!u) return err(res, 404, 'not_found', 'User not found');
    const a = req.body?.action;
    if (!['resend_verification', 'send_password_reset'].includes(a)) return err(res, 400, 'validation_failed', 'unknown action');
    console.log(`[mock ${req.appKey}] ${a} queued for ${u.email}`); res.status(202).json({ status: 'queued' });
  });
  r.get('/users/:id/activity', need('users.activity'), (req, res) => res.json({ items: [{ at: ago(30), event: 'signed_in' }, { at: ago(32), event: 'viewed_dashboard' }] }));
  app.use('/:app/support/v1', r);

  return new Promise((ok) => {
    const srv = app.listen(env.MOCK_PORT, '127.0.0.1', () => { console.log(`  Pretend apps    http://127.0.0.1:${env.MOCK_PORT}  (local stand-ins that follow the Support API spec)`); ok(srv); });
  });
}

module.exports = { start };
