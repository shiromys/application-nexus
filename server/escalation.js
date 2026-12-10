'use strict';
// Escalations: support passes an issue to an app admin. The server builds the email, so the
// preview support sees and the email the admin gets always come from the same values.
const crypto = require('crypto');
const { get, all, run, audit, getSetting } = require('./db');
const mail = require('./email');
const adapter = require('./adapter');
const sync = require('./sync');
const { byKey } = require('./apps');
const env = require('./env');

const { SEV } = mail;
const CATS = ['Grant or fix access', 'Data correction', 'Payment or billing', 'Bug or outage', 'Security or privacy', 'Account change', 'Other'];
const IMPACTS = ['One user', 'Several users', 'All users of the app'];
const FLAGS = ['Payment involved', 'Security or privacy risk', 'User is waiting now'];
const STATUSES = ['sent', 'acknowledged', 'in_progress', 'resolved'];
const STATUS_LABEL = { sent: 'Waiting for admin', acknowledged: 'Acknowledged', in_progress: 'In progress', resolved: 'Resolved' };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const splitId = (id) => { const i = String(id).indexOf('-'); return { app: id.slice(0, i), ext: id.slice(i + 1) }; };
const nextId = async () => `ESC-${((await get("SELECT MAX(CAST(SUBSTR(id, 5) AS INTEGER)) AS m FROM escalations")).m || 1000) + 1}`;
const contactsFor = async (app) => { const c = (await getSetting('contacts', {}))[app] || {}; return [c.p, c.b].filter(Boolean); };

async function validate(f, agent) {
  const errs = [];
  const { app, ext } = splitId(String(f.ticketId || ''));
  const ticket = await get('SELECT * FROM tickets WHERE app = ? AND ext_id = ?', app, ext);
  if (!ticket) return { errs: ['Ticket not found.'] };
  if (!SEV[f.severity]) errs.push('Choose a severity.');
  if (!CATS.includes(f.category)) errs.push('Choose a category.');
  if (!IMPACTS.includes(f.impact)) errs.push('Choose the impact.');
  const sla = Number(f.sla); if (!Number.isInteger(sla) || sla < 5 || sla > 10080) errs.push('SLA must be between 5 minutes and 7 days.');
  let tat = Number(f.tat), tatCustom = null;
  if (f.tatCustom) {
    const d = new Date(f.tatCustom);
    if (isNaN(d) || d.getTime() < Date.now()) errs.push('The resolve-by time must be in the future.'); else tatCustom = d.toISOString();
  } else if (!Number.isInteger(tat) || tat < 15 || tat > 43200) errs.push('TAT must be between 15 minutes and 30 days.');
  const flags = (Array.isArray(f.flags) ? f.flags : []).filter((x) => FLAGS.includes(x));
  const cap = (s, n) => String(s || '').trim().slice(0, n);
  const summary = cap(f.summary, 2000), checked = cap(f.checked, 2000), action = cap(f.action, 2000);
  if (!summary) errs.push('Add an issue summary.');
  if (!action) errs.push('Say what you need the admin to do.');
  const to = String(f.to || '').trim().toLowerCase();
  if (!EMAIL_RE.test(to)) errs.push('Choose who to send this to.');
  else if (!(await contactsFor(app)).map((x) => x.toLowerCase()).includes(to) && agent.role !== 'admin') errs.push('That address is not an escalation contact for this app. Ask an admin to add it in Settings.');
  const ccList = String(f.cc || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (ccList.length > 5 || ccList.some((x) => !EMAIL_RE.test(x))) errs.push('Cc must be up to 5 valid email addresses.');
  return { errs, app, ext, ticket, v: { ticketId: `${app}-${ext}`, to, cc: ccList.join(', '), severity: f.severity, category: f.category, impact: f.impact, sla, tat: tatCustom ? 0 : tat, tatCustom,
    flags, summary, checked, action, includeMsg: !!f.includeMsg, includeEmail: !!f.includeEmail } };
}

function compute(v, id, agentName, raisedISO) {
  const raised = new Date(raisedISO || Date.now());
  const e = Object.assign({}, v, { id, raisedBy: agentName, raisedAt: raised.toISOString() });
  e.slaDue = new Date(raised.getTime() + v.sla * 60000).toISOString();
  e.tatDue = v.tatCustom || new Date(raised.getTime() + v.tat * 60000).toISOString();
  e.slaLabel = mail.labelMin(v.sla);
  e.tatLabel = v.tatCustom ? 'Custom deadline' : mail.labelMin(v.tat);
  return e;
}
async function ctxFor(app, ext, link) {
  const ticket = await get('SELECT * FROM tickets WHERE app = ? AND ext_id = ?', app, ext);
  const user = await get('SELECT * FROM users WHERE app = ? AND ext_id = ?', app, ticket.user_ext_id) || { name: ticket.user_email || 'Unknown user', email: ticket.user_email || '' };
  const last = await get("SELECT body_text FROM messages WHERE app = ? AND ext_id = ? AND type = 'user' ORDER BY created_at DESC LIMIT 1", app, ext);
  return { ticket, user, appName: byKey[app].name, ticketRef: `${app}-${ext}`, lastUserMessage: last?.body_text || '', link };
}

async function preview(f, agent) {
  const r = await validate(f, agent);
  if (!r.ticket) return { errors: r.errs };
  // Preview never blocks on missing text fields: it shows what the email will look like so far.
  const v = r.v; const id = await nextId();
  const e = compute(v, id, agent.name);
  if (isNaN(new Date(e.slaDue)) || isNaN(new Date(e.tatDue))) return { errors: r.errs };
  const em = mail.build(e, await ctxFor(r.app, r.ext, `${env.PUBLIC_URL}/e/${id}?token=(a private code is added when you send)`));
  return { errors: r.errs, to: e.to, cc: e.cc, subject: em.subject, html: em.html, text: em.text, slaDue: e.slaDue, tatDue: e.tatDue };
}

async function addNote(app, ext, text, authorName) {
  try {
    await adapter.postMessage(byKey[app], ext, { type: 'note', body_text: text, author: authorName }, { agent: 'nexus-system', idem: adapter.newKey() });
    await sync.syncTicket(byKey[app], ext);
  } catch (e) { console.warn(`[escalation] could not add note to ${app}-${ext}: ${e.message}`); }
}

async function create(f, agent) {
  const r = await validate(f, agent);
  if (r.errs.length) return { errors: r.errs };
  const id = await nextId(), token = crypto.randomBytes(24).toString('hex');
  const e = compute(r.v, id, agent.name);
  const link = `${env.PUBLIC_URL}/e/${id}?token=${token}`;
  const em = mail.build(e, await ctxFor(r.app, r.ext, link));
  const history = [{ t: e.raisedAt, text: `Email sent to ${e.to}${e.cc ? ` (cc ${e.cc})` : ''}` }];
  await run(`INSERT INTO escalations (id, app, ticket_ext_id, to_email, cc, severity, category, impact, flags, sla_min, tat_min, tat_custom, sla_due, tat_due, sla_label, tat_label,
        summary, checked, action, include_msg, include_email, raised_by, raised_at, status, history, email_subject, email_text, email_html, token)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  id, r.app, r.ext, e.to, e.cc, e.severity, e.category, e.impact, JSON.stringify(e.flags), e.sla, e.tat, e.tatCustom, e.slaDue, e.tatDue, e.slaLabel, e.tatLabel,
  e.summary, e.checked, e.action, e.includeMsg ? 1 : 0, e.includeEmail ? 1 : 0, agent.name, e.raisedAt, 'sent', JSON.stringify(history), em.subject, em.text, em.html, token);
  const status = await mail.send({ to: e.to, cc: e.cc, subject: em.subject, text: em.text, html: em.html, kind: 'escalation' });
  await audit(agent.name, r.app, `Escalated to app admin (${SEV[e.severity].label}, ${id})`, e.ticketId);
  await addNote(r.app, r.ext, `Escalated to ${e.to} as ${id}: ${SEV[e.severity].label}, SLA ${e.slaLabel}, TAT ${e.tatCustom ? 'by ' + mail.fmtWhen(e.tatDue) : e.tatLabel}.`, agent.name);
  return { escalation: shape(await get('SELECT * FROM escalations WHERE id = ?', id)), mailStatus: status };
}

function shape(r) {
  return {
    id: r.id, ticketId: `${r.app}-${r.ticket_ext_id}`, app: r.app, to: r.to_email, cc: r.cc, severity: r.severity, category: r.category, impact: r.impact,
    flags: JSON.parse(r.flags || '[]'), sla: r.sla_min, tat: r.tat_min, tatCustom: r.tat_custom, slaDue: r.sla_due, tatDue: r.tat_due, slaLabel: r.sla_label, tatLabel: r.tat_label,
    summary: r.summary, checked: r.checked, action: r.action, includeMsg: !!r.include_msg, includeEmail: !!r.include_email, raisedBy: r.raised_by, raisedAt: r.raised_at,
    status: r.status, ackAt: r.ack_at, resolvedAt: r.resolved_at, history: JSON.parse(r.history || '[]'),
    email: { subject: r.email_subject, text: r.email_text, html: r.email_html, to: r.to_email, cc: r.cc }
  };
}

async function setStatus(row, status, who, note) {
  if (!STATUSES.includes(status)) throw new Error('Unknown status');
  const now = new Date().toISOString();
  let ack = row.ack_at, res = row.resolved_at;
  if (status === 'acknowledged' || status === 'in_progress') { ack = ack || now; res = null; }
  if (status === 'resolved') { ack = ack || now; res = now; }
  if (status === 'sent') { ack = null; res = null; }
  const history = JSON.parse(row.history || '[]');
  const label = { sent: 'Back to waiting for the admin', acknowledged: 'Acknowledged', in_progress: 'Admin is working on it', resolved: 'Marked resolved' }[status];
  history.push({ t: now, text: `${label} by ${who}${note ? `: ${note}` : ''}` });
  await run('UPDATE escalations SET status = ?, ack_at = ?, resolved_at = ?, history = ? WHERE id = ?', status, ack, res, JSON.stringify(history), row.id);
  await audit(who, row.app, `Escalation ${row.id} set to ${STATUS_LABEL[status].toLowerCase()}`, `${row.app}-${row.ticket_ext_id}`);
  await addNote(row.app, row.ticket_ext_id, `${row.id}: ${label} by ${who}${note ? `. Note: ${note}` : '.'}`, who);
}

async function remind(row, who, auto, why) {
  const subject = `[REMINDER] ${row.email_subject}`;
  const intro = why || 'Support is waiting for a response on this escalation.';
  const link = `${env.PUBLIC_URL}/e/${row.id}?token=${row.token}`;
  const text = `${intro}\n\nOpen the private link to respond: ${link}\n\n${row.email_text}`;
  const html = `<p style="font:14px Arial;margin:0 0 12px"><b>${mail.esc(intro)}</b> <a href="${mail.esc(link)}">Open the private link to respond</a>.</p>${row.email_html}`;
  const status = await mail.send({ to: row.to_email, cc: row.cc, subject, text, html, kind: auto ? 'reminder (automatic)' : 'reminder' });
  const history = JSON.parse(row.history || '[]');
  history.push({ t: new Date().toISOString(), text: `${auto ? 'Automatic reminder' : 'Reminder'} emailed to ${row.to_email}` });
  await run('UPDATE escalations SET history = ? WHERE id = ?', JSON.stringify(history), row.id);
  await audit(who, row.app, `Sent reminder for ${row.id}${auto ? ' (automatic)' : ''}`, `${row.app}-${row.ticket_ext_id}`);
  return status;
}

// Runs every minute: nudges the admin when an SLA or TAT passes with no response.
async function reminderJob() {
  if ((await getSetting('remind', true)) === false) return;
  const now = new Date().toISOString();
  for (const row of await all("SELECT * FROM escalations WHERE status != 'resolved'")) {
    try {
      if (!row.ack_at && !row.sla_reminded && row.sla_due < now) {
        await run('UPDATE escalations SET sla_reminded = 1 WHERE id = ?', row.id);
        await remind(row, 'Nexus (automatic)', true, `The acknowledge-by time (${mail.fmtWhen(row.sla_due)}) has passed.`);
      } else if (!row.tat_reminded && row.tat_due < now) {
        await run('UPDATE escalations SET tat_reminded = 1 WHERE id = ?', row.id);
        await remind(await get('SELECT * FROM escalations WHERE id = ?', row.id), 'Nexus (automatic)', true, `The resolve-by time (${mail.fmtWhen(row.tat_due)}) has passed.`);
      }
    } catch (e) { console.warn('[reminders] ' + e.message); }
  }
}

module.exports = { CATS, IMPACTS, FLAGS, STATUS_LABEL, validate, preview, create, shape, setStatus, remind, reminderJob, splitId };
