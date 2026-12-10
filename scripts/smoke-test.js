'use strict';
// Checks a RUNNING Nexus end to end: sign in, read, reply, escalate, open the admin's private link, receive a webhook.
// Start the app first (npm start), then run: npm test
const BASE = process.env.NEXUS_URL || 'http://localhost:3000';
let cookie = '', fails = 0;
const H = () => ({ 'Content-Type': 'application/json', 'X-Requested-With': 'nexus', Cookie: cookie });
async function j(method, path, body) {
  const r = await fetch(BASE + path, { method, headers: H(), body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const t = await r.text(); let d = null; try { d = JSON.parse(t); } catch { d = t; }
  return { status: r.status, data: d };
}
function check(name, ok, extra) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + JSON.stringify(extra)}`); if (!ok) fails++; }

(async () => {
  let r = await j('GET', '/api/tickets'); check('API refuses anonymous requests', r.status === 401, r.status);
  r = await j('POST', '/api/login', { email: 'agent@nexus.local', password: 'wrong' }); check('wrong password is refused', r.status === 401, r.status);
  r = await j('POST', '/api/login', { email: 'agent@nexus.local', password: process.env.NEXUS_DEV_PASSWORD || 'nexus-dev' }); check('sign in works', r.status === 200, r);
  r = await j('GET', '/api/tickets'); check('inbox loads tickets from the apps', r.status === 200 && r.data.tickets.length >= 10, r.data.tickets?.length);
  const first = r.data.tickets.find((t) => t.app === 'ira' && t.status === 'open');
  r = await j('GET', `/api/tickets/${first.id}`); check('ticket opens with messages and user', r.data.messages?.length > 0 && r.data.user?.name, r.data);
  r = await j('POST', `/api/tickets/${first.id}/messages`, { type: 'reply', text: 'Smoke test reply' }); check('reply is sent through the app API', r.status === 200, r.data);
  r = await j('GET', `/api/tickets/${first.id}`); check('reply shows in the thread', r.data.messages.some((m) => m.text === 'Smoke test reply' && m.type === 'reply'), r.data.messages.map((m) => m.text));
  r = await j('PATCH', `/api/tickets/${first.id}`, { priority: 'high' }); check('ticket priority can change', r.status === 200, r.data);

  const form = { ticketId: first.id, severity: 'p1', category: 'Data correction', impact: 'One user', sla: 60, tat: 1440, summary: 'Smoke test issue', checked: 'Checked logs', action: 'Please fix', to: 'ira-admin@example.test', includeMsg: true };
  r = await j('POST', '/api/escalations/preview', form); check('escalation preview matches the form', r.data.subject?.includes('[P1]') && r.data.text.includes('Smoke test issue') && !r.data.errors?.length, r.data);
  r = await j('POST', '/api/escalations', Object.assign({}, form, { to: 'stranger@example.com' })); check('unlisted contact is refused for agents', r.status === 400, r.data);
  r = await j('POST', '/api/escalations', form); check('escalation is created', r.status === 200 && r.data.escalation?.id, r.data);
  const e = r.data.escalation;
  const token = (e.email.text.match(/token=([a-f0-9]+)/) || [])[1];
  check('email contains severity, SLA, TAT and the private link', e.email.text.includes('P1') && e.email.text.includes('1 hour') && e.email.text.includes('1 day') && !!token, e.email.text.slice(0, 200));
  r = await fetch(`${BASE}/e/${e.id}?token=bad`); check('private page refuses a wrong token', r.status === 404, r.status);
  r = await fetch(`${BASE}/e/${e.id}?token=${token}`); check('private page opens with the right token', r.status === 200 && (await r.text()).includes(e.id), r.status);
  r = await fetch(`${BASE}/e/${e.id}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `token=${token}&action=acknowledged&note=On+it` });
  check('admin can acknowledge from the private page', r.status === 200, r.status);
  r = await j('GET', '/api/escalations'); check('status updated in the Nexus', r.data.escalations.find((x) => x.id === e.id)?.status === 'acknowledged', r.data.escalations[0]);
  r = await j('GET', '/api/outbox'); check('agents cannot read the outbox', r.status === 403, r.status);

  r = await j('POST', '/api/dev/simulate/rev'); check('pretend app creates a ticket', r.status === 200, r.data);
  await new Promise((ok) => setTimeout(ok, 1200));
  r = await j('GET', '/api/tickets?q=' + encodeURIComponent(r.data.subject || 'zzz')); check('webhook brought the new ticket in', r.data.tickets?.some((t) => t.unread), r.data);
  r = await fetch(`${BASE}/webhooks/rev`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature': 'deadbeef' }, body: '{}' }); check('webhook with a bad signature is refused', r.status === 401, r.status);
  r = await j('POST', '/api/login', { email: 'ravi@nexus.local', password: 'nexus-dev' }); r = await j('GET', '/api/tickets'); check('app-scoped agent sees only their apps', r.data.tickets.every((t) => ['rev', 'sla', 'blm'].includes(t.app)), [...new Set(r.data.tickets.map((t) => t.app))]);
  r = await j('POST', '/api/login', { email: 'viewer@nexus.local', password: 'nexus-dev' }); r = await j('POST', `/api/tickets/${first.id}/messages`, { type: 'reply', text: 'x' }); check('viewer cannot reply', r.status === 403, r.status);
  r = await j('POST', '/api/login', { email: 'admin@nexus.local', password: 'nexus-dev' });
  const mp = process.env.NEXUS_MOCK_PORT || 4100;
  r = await j('POST', '/api/apps', { name: 'Smoke Real App', baseUrl: `http://127.0.0.1:${mp}/ira/support/v1`, apiKey: 'wrong-key' });
  check('app can be added from the UI API', r.status === 200 && r.data.app?.key && r.data.webhookSecret, r.data);
  check('a wrong API key is reported as unreachable', r.data.reachable === false, r.data);
  const nk = r.data.app.key;
  r = await j('PATCH', `/api/apps/${nk}`, { apiKey: 'mock-key-ira' }); check('API key can be replaced', r.status === 200 && r.data.app.health?.ok === true, r.data);
  check('API key is never returned', !JSON.stringify(r.data).includes('mock-key-ira'), r.data.app);
  await new Promise((ok) => setTimeout(ok, 1500));
  r = await j('GET', `/api/tickets?app=${nk}&status=all`); check('new app tickets are synced', r.data.tickets?.length > 0, r.data);
  r = await j('POST', '/api/login', { email: 'agent@nexus.local', password: 'nexus-dev' }); r = await j('POST', '/api/apps', { name: 'x', baseUrl: 'http://x', apiKey: 'k' }); check('agents cannot add apps', r.status === 403, r.status);
  r = await j('POST', '/api/login', { email: 'admin@nexus.local', password: 'nexus-dev' }); r = await j('DELETE', `/api/apps/${nk}`); check('app can be removed', r.status === 200, r.data);
  console.log(fails ? `\n${fails} check(s) failed.` : '\nAll checks passed.'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('Could not reach the Nexus. Is it running? ' + e.message); process.exit(1); });
