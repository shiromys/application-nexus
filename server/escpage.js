'use strict';
// The private page an app admin opens from the escalation email.
// No Nexus login needed: the long random token in the link is the key. Plain HTML, no scripts.
const crypto = require('crypto');
const express = require('express');
const { get } = require('./db');
const mail = require('./email');
const esc = require('./escalation');
const { byKey } = require('./apps');

const router = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const find = async (id, token) => { const r = await get('SELECT * FROM escalations WHERE id = ?', String(id)); return r && token && same(r.token, token) ? r : null; };

const CSS = `body{font:15px/1.5 Arial,Helvetica,sans-serif;background:#f4f5f2;color:#1b2220;margin:0;padding:24px}main{max-width:720px;margin:0 auto;background:#fff;border:1px solid #dfe3de;border-radius:12px;padding:24px}
h1{font-size:18px;margin:0 0 4px}.muted{color:#66706c;font-size:13px}table{border-collapse:collapse;width:100%;margin:14px 0}th{text-align:left;color:#66706c;font-weight:500;padding:4px 14px 4px 0;white-space:nowrap;vertical-align:top;width:1%}td{padding:4px 0}
h3{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#66706c;margin:16px 0 4px}p{margin:0;white-space:pre-wrap}.pill{display:inline-block;padding:2px 10px;border-radius:99px;background:#e6f1ee;color:#0f6b5c;font-size:13px}
textarea{width:100%;box-sizing:border-box;min-height:70px;margin:10px 0;padding:8px;font:inherit;border:1px solid #cfd5cf;border-radius:8px}button{font:inherit;padding:8px 14px;border-radius:8px;border:1px solid #0f6b5c;background:#0f6b5c;color:#fff;cursor:pointer;margin-right:8px}button.alt{background:#fff;color:#0f6b5c}
ul{padding-left:18px;color:#444}`;

function page(r, notice) {
  const e = esc.shape(r);
  const done = r.status === 'resolved';
  const rows = [['Escalation', e.id], ['Application', (byKey[r.app] || { name: r.app }).name], ['Severity', e.severity.toUpperCase()], ['Category', e.category], ['Impact', e.impact],
    ['Acknowledge by', mail.fmtWhen(e.slaDue)], ['Resolve by', mail.fmtWhen(e.tatDue)], ['Raised by', `${e.raisedBy}, ${mail.fmtWhen(e.raisedAt)}`], ['Ticket', `${e.ticketId}`]];
  const hist = e.history.map((h) => `<li>${mail.esc(mail.fmtWhen(h.t))}: ${mail.esc(h.text)}</li>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${mail.esc(e.id)} · Application Nexus</title><style>${CSS}</style></head><body><main>
<h1>Escalation ${mail.esc(e.id)}</h1><div class="muted">Status: <span class="pill">${mail.esc(esc.STATUS_LABEL[e.status])}</span></div>
${notice ? `<p style="margin-top:12px;color:#0f6b5c"><b>${mail.esc(notice)}</b></p>` : ''}
<table>${rows.map((x) => `<tr><th>${mail.esc(x[0])}</th><td>${mail.esc(x[1])}</td></tr>`).join('')}</table>
<h3>Issue summary</h3><p>${mail.esc(e.summary)}</p><h3>What support already checked</h3><p>${mail.esc(e.checked || 'Nothing noted')}</p><h3>Action needed from you</h3><p>${mail.esc(e.action)}</p>
<h3>History</h3><ul>${hist}</ul>
${done ? '<p class="muted" style="margin-top:16px">This escalation is resolved. Nothing more to do.</p>' : `<form method="post" action="/e/${encodeURIComponent(e.id)}"><input type="hidden" name="token" value="${mail.esc(r.token)}">
<h3>Your update</h3><textarea name="note" maxlength="1000" placeholder="Optional note for the support team"></textarea>
${e.status === 'sent' ? '<button name="action" value="acknowledged">Acknowledge</button>' : ''}<button class="alt" name="action" value="in_progress">I am working on it</button><button name="action" value="resolved">Mark resolved</button></form>`}
</main></body></html>`;
}

router.get('/e/:id', wrap(async (req, res) => {
  const r = await find(req.params.id, req.query.token);
  if (!r) return res.status(404).type('html').send('<!doctype html><title>Not found</title><p style="font:15px Arial;padding:24px">This link is not valid.</p>');
  res.set('Cache-Control', 'no-store').type('html').send(page(r));
}));
router.post('/e/:id', express.urlencoded({ extended: false, limit: '10kb' }), wrap(async (req, res) => {
  const r = await find(req.params.id, req.body.token);
  if (!r) return res.status(404).type('html').send('<!doctype html><title>Not found</title><p style="font:15px Arial;padding:24px">This link is not valid.</p>');
  const action = String(req.body.action || '');
  if (!['acknowledged', 'in_progress', 'resolved'].includes(action)) return res.status(400).send('Unknown action');
  if (r.status === 'resolved') return res.set('Cache-Control', 'no-store').type('html').send(page(r, 'Already resolved.'));
  await esc.setStatus(r, action, `${r.to_email} (app admin)`, String(req.body.note || '').trim().slice(0, 1000));
  res.set('Cache-Control', 'no-store').type('html').send(page(await get('SELECT * FROM escalations WHERE id = ?', r.id), 'Thank you. Support has been updated.'));
}));

module.exports = router;
