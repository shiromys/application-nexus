'use strict';
// Builds the escalation email from the values support chose, and sends it.
// With no SMTP set, every email is stored in the "dev outbox" (visible in the app) instead of being delivered.
const nodemailer = require('nodemailer');
const env = require('./env');
const { run } = require('./db');

// Priorities P0 to P4. SLA = time for the app admin to acknowledge, TAT = time to resolve (minutes).
// The old four severities stay only so escalations raised before this change still display correctly.
const SEV = {
  p0: { label: 'P0', sla: 60, tat: 1440 },
  p1: { label: 'P1', sla: 60, tat: 1440 },
  p2: { label: 'P2', sla: 240, tat: 2880 },
  p3: { label: 'P3', sla: 240, tat: 2880 },
  p4: { label: 'P4', sla: 1440, tat: 4320 },
  critical: { label: 'Critical', sla: 30, tat: 240, legacy: true },
  high: { label: 'High', sla: 120, tat: 1440, legacy: true },
  medium: { label: 'Medium', sla: 480, tat: 4320, legacy: true },
  low: { label: 'Low', sla: 1440, tat: 10080, legacy: true }
};
const transport = env.SMTP_URL ? nodemailer.createTransport(env.SMTP_URL) : null;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function labelMin(m) {
  if (m < 60) return `${m} minutes`;
  if (m < 1440) { const h = m / 60; return `${h} ${h === 1 ? 'hour' : 'hours'}`; }
  const d = m / 1440; return `${d} ${d === 1 ? 'day' : 'days'}`;
}
const fmtWhen = (iso) => new Date(iso).toLocaleString('en-US', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });

// e: escalation values. ctx: { ticket, user, appName, lastUserMessage, link }
function build(e, ctx) {
  const sev = SEV[e.severity].label;
  const rows = [
    ['Escalation ID', e.id], ['Severity', sev.toUpperCase()], ['Category', e.category], ['Application', ctx.appName],
    ['Impact', e.impact], ['Flags', e.flags.length ? e.flags.join(', ') : 'None'],
    ['SLA: acknowledge within', e.slaLabel], ['Acknowledge by', fmtWhen(e.slaDue)],
    ['TAT: resolve within', e.tatLabel], ['Resolve by', fmtWhen(e.tatDue)],
    ['Ticket', `${ctx.ticketRef}: ${ctx.ticket.subject}`],
    ['User', ctx.user.name + (e.includeEmail ? ` (${ctx.user.email})` : ' (email withheld, see the private link)')],
    ['Raised by', `${e.raisedBy} on ${fmtWhen(e.raisedAt)}`]
  ];
  const blocks = [
    ['Issue summary', e.summary || '(not filled in yet)'],
    ['What support already checked', e.checked || '(not filled in yet)'],
    ['Action needed from you', e.action || '(not filled in yet)']
  ];
  if (e.includeMsg && ctx.lastUserMessage) blocks.push(['Latest message from the user', ctx.lastUserMessage.length > 400 ? ctx.lastUserMessage.slice(0, 400) + '…' : ctx.lastUserMessage]);
  const how = `Open this private link to acknowledge or resolve the escalation: ${ctx.link}  Do not forward this email, because anyone with the link can update the escalation.`;
  const subject = `[${sev.toUpperCase()}] [${ctx.appName}] Escalation ${e.id}: ${ctx.ticket.subject}`;
  const text = `${subject}\n\n${rows.map((r) => `${r[0]}: ${r[1]}`).join('\n')}\n\n${blocks.map((b) => `${b[0].toUpperCase()}\n${b[1]}`).join('\n\n')}\n\n${how}\n\nSent by Application Nexus (raised by ${e.raisedBy})`;
  const html = `<div style="font:14px/1.5 Arial,Helvetica,sans-serif;color:#1b2220">
<table style="border-collapse:collapse;width:100%;margin-bottom:8px">${rows.map((r) => `<tr><th style="text-align:left;color:#66706c;font-weight:500;padding:3px 12px 3px 0;white-space:nowrap;vertical-align:top;width:1%">${esc(r[0])}</th><td style="padding:3px 0">${esc(r[1])}</td></tr>`).join('')}</table>
${blocks.map((b) => `<h4 style="margin:14px 0 3px;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#66706c">${esc(b[0])}</h4><p style="margin:0;white-space:pre-wrap">${esc(b[1])}</p>`).join('')}
<p style="margin:16px 0 0;padding-top:10px;border-top:1px solid #dfe3de;color:#66706c">Open this <a href="${esc(ctx.link)}" style="color:#0f6b5c">private link</a> to acknowledge or resolve the escalation. Do not forward this email, because anyone with the link can update the escalation.</p>
<p style="margin:8px 0 0;font-size:12px;color:#66706c">Sent by Application Nexus (raised by ${esc(e.raisedBy)})</p></div>`;
  return { subject, text, html };
}

async function send({ to, cc, subject, text, html, kind }) {
  let status = 'stored in dev outbox (no SMTP set)';
  if (transport) {
    try { await transport.sendMail({ from: env.MAIL_FROM, to, cc: cc || undefined, subject, text, html }); status = 'sent'; }
    catch (e) { status = `failed: ${e.message}`; console.warn('[mail] ' + status); }
  }
  await run('INSERT INTO outbox (at, to_email, cc, subject, text, html, kind, status) VALUES (?,?,?,?,?,?,?,?)', new Date().toISOString(), to, cc || '', subject, text, html, kind || 'escalation', status);
  return status;
}

module.exports = { SEV, labelMin, fmtWhen, esc, build, send };
