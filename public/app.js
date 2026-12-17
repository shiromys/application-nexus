'use strict';
/* Application Nexus: browser app. Talks only to the Nexus server (/api). */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rel = (iso) => { const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000)); return m < 1 ? 'now' : m < 60 ? m + 'm' : m < 1440 ? Math.round(m / 60) + 'h' : Math.round(m / 1440) + 'd'; };
const full = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const fmtWhen = (iso) => new Date(iso).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const fmtDur = (m) => (m < 60 ? Math.round(m) + ' min' : m < 1440 ? (m / 60).toFixed(1) + ' h' : (m / 1440).toFixed(1) + ' d');
const labelMin = (m) => (m < 60 ? `${m} minutes` : m < 1440 ? `${m / 60} ${m === 60 ? 'hour' : 'hours'}` : `${m / 1440} ${m === 1440 ? 'day' : 'days'}`);
const toLocalInput = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => (el.hidden = true), 3200); }

const S = { me: null, boot: null, tickets: [], detail: null, sel: null, status: 'open', apps: new Set(), pri: '', ass: '', q: '', mode: 'reply', drafts: {}, ptab: 'info', pdata: {}, view: 'inbox', escs: [], sla: Number(localStorage.getItem('nexus.sla')) || 4 };
const CANNED_DEFAULT = [
  ['Thanks for reporting', 'Thanks for letting us know. We are looking into this now and will update you here as soon as we have more.'],
  ['Need more details', 'Could you share a screenshot or the exact steps you took before this happened? That will help us find the cause quickly.'],
  ['Fixed, please retry', 'This is fixed on our side. Please refresh the page and try again, and tell us if you still see the problem.'],
  ['Refund approved', 'Your refund has been approved. It usually appears on your statement within 5 to 10 business days.']
];
const canned = () => { try { return JSON.parse(localStorage.getItem('nexus.canned')) || CANNED_DEFAULT; } catch { return CANNED_DEFAULT; } };
const appBy = (k) => S.boot.apps.find((a) => a.key === k) || { key: k, name: k, hue: 200 };
const dotOf = (k) => `<span class="dot" style="background:hsl(${appBy(k).hue} 55% 46%)"></span>`;
const isWriter = () => S.me.role !== 'viewer', isAdmin = () => S.me.role === 'admin';
const agentName = (email) => (email ? (email === S.me.email ? 'you' : (S.boot.agents.find((a) => a.email === email)?.name || email)) : '');

async function api(method, path, body) {
  const r = await fetch('/api' + path, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nexus' }, body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* empty */ }
  if (r.status === 401 && path !== '/login') { showLogin(); throw new Error('Signed out'); }
  if (!r.ok) { const e = new Error(d?.error || `Request failed (${r.status})`); e.data = d; throw e; }
  return d;
}
const attempt = async (fn) => { try { return await fn(); } catch (e) { if (e.message !== 'Signed out') toast(e.message); return null; } };

/* ---------- sign in / out ---------- */
const setWho = () => { $('#whoName').textContent = S.me.name; $('#who').textContent = [S.me.role, S.me.email].filter(Boolean).join(' \u00b7 '); $('#avatar').textContent = (S.me.name || '?').split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase(); };
function showLogin() { S.me = null; $('#shell').hidden = true; $('#login').hidden = false; $('#lPass').value = ''; }
$('#loginForm').addEventListener('submit', async (ev) => {
  ev.preventDefault(); $('#lErr').textContent = '';
  try { await api('POST', '/login', { email: $('#lEmail').value, password: $('#lPass').value }); await start(); }
  catch (e) { $('#lErr').textContent = e.message; }
});
$('#pwToggle').addEventListener('click', (e) => { const p = $('#lPass'), show = p.type === 'password'; p.type = show ? 'text' : 'password'; e.currentTarget.textContent = show ? 'Hide' : 'Show'; e.currentTarget.setAttribute('aria-pressed', String(show)); e.currentTarget.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); });
/* ---------- appearance: light, dark, or follow the device ---------- */
const DARKMQ = matchMedia('(prefers-color-scheme: dark)');
const themePref = () => { try { const t = localStorage.getItem('nexus.theme'); return t === 'light' || t === 'dark' ? t : 'system'; } catch { return 'system'; } };
const themeNow = () => (themePref() === 'system' ? (DARKMQ.matches ? 'dark' : 'light') : themePref());
function applyTheme(pref) {
  try { if (pref === 'system') localStorage.removeItem('nexus.theme'); else localStorage.setItem('nexus.theme', pref); } catch {}
  if (pref === 'system') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', pref);
  const dark = themeNow() === 'dark', b = $('#themeBtn');
  b.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode'); b.dataset.mode = dark ? 'dark' : 'light';
  document.querySelectorAll('[data-theme-set]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.themeSet === pref)));
}
$('#themeBtn').addEventListener('click', () => applyTheme(themeNow() === 'dark' ? 'light' : 'dark'));
document.querySelectorAll('[data-theme-set]').forEach((x) => x.addEventListener('click', () => applyTheme(x.dataset.themeSet)));
DARKMQ.addEventListener('change', () => applyTheme(themePref()));
applyTheme(themePref());
$('#logout').addEventListener('click', async () => { await api('POST', '/logout').catch(() => {}); showLogin(); });

async function start() {
  S.boot = await api('GET', '/bootstrap'); S.me = S.boot.me;
  $('#login').hidden = true; $('#shell').hidden = false;
  setWho();
  $('#envTag').textContent = S.boot.env.mock ? 'Pretend apps' : 'Live apps'; $('#envTag').hidden = !S.boot.env.mock;
  $('#sim').hidden = !(S.boot.env.mock && isWriter());
  await loadTickets(); await loadEscs();
  const first = visible()[0]; if (first) { S.sel = first.id; await loadDetail(); }
  renderAll(); setView('inbox');
}

/* ---------- data ---------- */
async function loadTickets() {
  const d = await api('GET', '/tickets?status=all' + (S.q.trim().length >= 2 ? '&q=' + encodeURIComponent(S.q.trim()) : ''));
  S.tickets = d.tickets;
}
async function loadEscs() { S.escs = (await api('GET', '/escalations')).escalations; }
async function loadDetail() {
  if (!S.sel) { S.detail = null; return; }
  try { S.detail = await api('GET', '/tickets/' + encodeURIComponent(S.sel)); { const dd = S.detail, tk = dd.ticket; if (!dd.user && tk.userId) dd.user = { id: tk.userId, app: tk.app, name: tk.userNameFromApp || tk.userEmail || 'Unknown user', email: tk.userEmail || '', plan: '', accountStatus: 'unknown', stub: true }; } const t = S.tickets.find((x) => x.id === S.sel); if (t) t.unread = false; }
  catch (e) { S.detail = null; if (e.message !== 'Signed out') toast(e.message); }
}
async function refreshApps() { S.boot.apps = (await api('GET', '/apps')).apps; }
const needsReply = (t) => t.status === 'open' && t.lastType === 'user';
const minsSince = (iso) => (Date.now() - new Date(iso)) / 60000;
function visible() {
  const q = S.q.trim().toLowerCase();
  return S.tickets.filter((t) => {
    if (S.apps.size && !S.apps.has(t.app)) return false;
    if (S.status !== 'all' && t.status !== S.status && q.length < 2) return false; // a search looks through every status
    if (S.pri && t.priority !== S.pri) return false;
    if (S.ass === 'me' && t.assignee !== S.me.email) return false;
    if (S.ass === 'none' && t.assignee) return false;
    return !(q.length === 1 && !(t.subject + t.userName).toLowerCase().includes(q));
  });
}

/* ---------- inbox rendering ---------- */
function renderRail() {
  const openN = (k) => S.tickets.filter((t) => t.status === 'open' && (!k || t.app === k)).length;
  let h = '<h2>Applications</h2>' + `<button class="app" data-app="" aria-pressed="${S.apps.size === 0}"><span class="dot" style="background:var(--muted)"></span>All apps<span class="n">${openN()}</span></button>`;
  for (const a of S.boot.apps.filter((x) => x.enabled)) {
    const slow = a.health && a.health.latencyMs > 1000, bad = !a.health || !a.health.ok;
    h += `<button class="app" data-app="${a.key}" aria-pressed="${S.apps.has(a.key)}"><span class="dot" style="background:hsl(${a.hue} 55% 46%)"></span>${esc(a.name)}<span class="n">${openN(a.key)}</span>
      <span class="h ${slow ? 'slow' : ''}" style="${bad ? 'background:var(--crit)' : ''}" title="${bad ? 'Not reachable' : slow ? 'Responding slowly (' + a.health.latencyMs + ' ms)' : 'API healthy'}"></span></button>`;
  }
  h += '<h2>Open means waiting on support</h2><div style="padding:0 8px;color:var(--muted);font-size:12px">Green dot: app API healthy. Amber: slow. Red: not reachable.</div>';
  $('#rail').innerHTML = h;
}
function renderTabs() {
  const base = S.tickets.filter((t) => !S.apps.size || S.apps.has(t.app));
  const c = (s) => (s === 'all' ? base.length : base.filter((t) => t.status === s).length);
  $('#tabs').innerHTML = [['open', 'Open'], ['pending', 'Pending'], ['resolved', 'Resolved'], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => `<button class="tab" role="tab" data-status="${k}" aria-selected="${S.status === k}" aria-label="${l}, ${c(k)}"><span class="tn">${c(k) > 999 ? Math.floor(c(k) / 1000) + 'k+' : c(k)}</span><span class="tl">${l}</span></button>`).join('');
}
function renderList() {
  const list = visible();
  if (!S.boot.apps.length) { $('#list').innerHTML = `<div class="empty">No applications are connected yet.${isAdmin() ? '<br><br><button class="btn primary" data-do="addapp">Add your first application</button>' : ' Ask an admin to add one.'}</div>`; return; }
  if (!list.length) { $('#list').innerHTML = (S.q.trim().length >= 2 ? `<div class="sbar"><span>No results for \u201c${esc(S.q.trim())}\u201d</span><button class="btn sm" data-clearq="1">Clear</button></div>` : '') + '<div class="empty"><b>Nothing here</b>No tickets match these filters. Clear the search or choose another status.</div>'; return; }
  const sq = S.q.trim();
  const sbar = sq.length >= 2 ? `<div class="sbar"><span><b>${list.length}</b> ${list.length === 1 ? 'result' : 'results'} for \u201c${esc(sq)}\u201d in all statuses</span><button class="btn sm" data-clearq="1">Clear</button></div>` : '';
  $('#list').innerHTML = sbar + list.map((t) => {
    const a = appBy(t.app), wait = needsReply(t) && minsSince(t.lastAt) > S.sla * 60;
    return `<button class="row ${t.unread ? 'unread' : ''}" data-id="${esc(t.id)}" aria-current="${t.id === S.sel}" style="--h:${a.hue}">
      <div class="l1"><span class="dot" style="background:hsl(${a.hue} 55% 46%)"></span>${esc(a.name)}<span class="t">${rel(t.updatedAt)}</span></div>
      <div class="sub">${esc(t.subject)}</div><div class="pv">${esc(t.userName)}: ${esc(t.preview)}</div>
      <div class="l3">${t.priority === 'urgent' || t.priority === 'high' ? `<span class="pill ${t.priority}">${t.priority}</span>` : ''}${wait ? `<span class="pill wait">waiting ${rel(t.lastAt)}</span>` : ''}
        ${t.status !== 'open' ? `<span class="pill">${t.status}</span>` : ''}${t.escCount ? '<span class="pill high">escalated</span>' : ''}${t.assignee ? `<span class="pill">${esc(agentName(t.assignee))}</span>` : ''}<span class="pill">${esc((t.channel || '').replace('_', ' '))}</span></div></button>`;
  }).join('');
}
function escChips(escs) {
  return escs.map((e) => `<button class="pill ${['critical', 'p0'].includes(e.severity) ? 'urgent' : ['high', 'p1'].includes(e.severity) ? 'high' : ''}" data-do="viewesc:${e.id}" title="View the email sent">${e.id} · ${S.boot.sev[e.severity].label} · ${S.boot.statusLabels[e.status]}</button>`).join('');
}
function renderThread() {
  const el = $('#thread'), d = S.detail;
  if (!d) { el.innerHTML = '<div class="empty" style="margin:auto"><b>No ticket selected</b>Choose one from the list to read the conversation and reply.</div>'; return; }
  const t = d.ticket, a = appBy(t.app), u = d.user || { name: t.userEmail, email: t.userEmail };
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`;
  const w = isWriter(), mode = w ? S.mode : 'reply';
  el.innerHTML = `<div class="th-head">
    <button class="btn back" id="back">Back</button> <button class="btn detailsbtn" id="details" style="float:right">User details</button>
    <h1>${esc(t.subject)}</h1>
    <div class="th-meta"><span class="dot" style="background:hsl(${a.hue} 55% 46%)"></span><b style="color:var(--ink);font-weight:500">${esc(a.name)}</b><span class="mono">${esc(t.id)}</span>
      <span>From <b style="color:var(--ink);font-weight:500">${esc(u.name)}</b>${u.email && u.email !== u.name ? ` (${esc(u.email)})` : ''}</span>
      <label>Status <select id="sStatus" ${w ? '' : 'disabled'}>${['open', 'pending', 'resolved', 'closed'].map((v) => opt(v, v, t.status)).join('')}</select></label>
      <label>Priority <select id="sPri" ${w ? '' : 'disabled'}>${['low', 'normal', 'high', 'urgent'].map((v) => opt(v, v, t.priority)).join('')}</select></label>
      <label>Assignee <select id="sAss" ${w ? '' : 'disabled'}>${opt('', 'Unassigned', t.assignee || '')}${S.boot.agents.map((g) => opt(g.email, g.email === S.me.email ? 'Me' : g.name, t.assignee || '')).join('')}</select></label>
      ${w ? '<button class="btn sm" id="escalate">Escalate to app admin</button>' : ''}${escChips(d.escalations)}</div></div>
  ${statusBanner(a)}
  <div class="msgs" id="msgs">${!d.messages.length && d.msgNote ? `<div class="secempty" role="status"><b>No messages to show</b><br>${esc(d.msgNote)}</div>` : ''}${d.messages.map((m) => `<div class="msg ${m.type}"><div class="who2"><b>${esc(m.author)}</b>${m.type === 'note' ? '<span>Internal note, not shown to the user</span>' : ''}<span>${full(m.at)}</span></div>
    <div class="body">${esc(m.text)}</div>${(m.attachments || []).map((f) => `<span class="att">${esc(f.name)} · ${esc(f.size)}</span>`).join('')}</div>`).join('')}</div>
  ${w ? `<div class="composer ${mode === 'note' ? 'isnote' : ''}"><div class="modes">
      <button class="mode" data-mode="reply" aria-pressed="${mode === 'reply'}">Reply to user</button><button class="mode" data-mode="note" aria-pressed="${mode === 'note'}">Internal note</button>
      <select id="canned" aria-label="Insert a saved reply"><option value="">Saved replies</option>${canned().map((c, i) => `<option value="${i}">${esc(c[0])}</option>`).join('')}</select></div>
    <textarea id="draft" placeholder="${mode === 'note' ? 'Write a note for your team' : (u.name && u.name !== 'Unknown user' ? 'Write a reply to ' + esc(u.name) : 'Write a reply')}">${esc(S.drafts[t.id] || '')}</textarea>
    <div class="crow"><span>${mode === 'note' ? 'Visible to support staff only.' : 'Sent to ' + esc(u.email) + ' through ' + esc(a.name) + '.'}</span><span class="sp"></span><span>Ctrl + Enter to send</span>
      <button class="btn primary" id="send">${mode === 'note' ? 'Add note' : 'Send reply'}</button></div></div>` : '<div class="readonly">Your role is read-only. You can read tickets but not reply or change them.</div>'}`;
  const ms = $('#msgs'); ms.scrollTop = ms.scrollHeight;
}
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');
const money = (a, c) => (a === undefined || a === null || a === '' ? '' : `${esc(a)} ${esc(c || '')}`.trim());
const dshort = (v) => (v ? new Date(v).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : '');
const dtime = (v) => (v ? new Date(v).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const TONE = { ok: 'ok', warning: 'warn', error: 'bad', info: '' };
const chip = (text, tone) => `<span class="chip2 ${tone || ''}">${esc(String(text).replace(/_/g, ' '))}</span>`;
const PLAN_TONE = { active: 'ok', trialing: '', past_due: 'bad', cancelled: 'warn', none: '' };
const EV_TONE = { paid: 'ok', open: 'warn', failed: 'bad', refunded: 'warn' };
const FAIL = { card_declined: 'Card declined', insufficient_funds: 'Not enough funds', expired_card: 'Card expired', authentication_failed: 'Authentication failed', other: 'Other reason' };

function statusBanner(a) {
  const st = a.health?.status; if (!st || st.state === 'operational') return '';
  return `<div class="appstatus ${st.state}"><b>${esc(a.name)} is ${st.state === 'outage' ? 'having an outage' : 'degraded'}.</b> ${esc(st.message || '')}<span>Check this before you reply${a.health?.manifest?.statusPageUrl && safeUrl(a.health.manifest.statusPageUrl) ? ` · <a href="${esc(safeUrl(a.health.manifest.statusPageUrl))}" target="_blank" rel="noopener noreferrer">status page</a>` : ''}</span></div>`;
}
const ITYPE = { plan: 'Plan', course: 'Course', addon: 'Add-on', credit_pack: 'Credits', other: 'Item' };
const isPay = (e) => /^payment_|^refunded$/.test(e.type);
const PAYLABEL = { payment_succeeded: 'Payment received', payment_failed: 'Payment failed', refunded: 'Refunded' };
function receiptText(e) {
  const bits = [];
  if (e.receipt_status === 'sent') bits.push(`Receipt sent ${dshort(e.receipt_sent_at)}${e.sent_to ? ' to ' + e.sent_to : ''}`);
  else if (e.receipt_status === 'not_sent') bits.push('Receipt not sent');
  else if (e.receipt_status === 'failed') bits.push('Receipt email failed to send');
  if (e.invoice_sent_at) bits.push(`Invoice sent ${dshort(e.invoice_sent_at)}${e.sent_to && e.receipt_status !== 'sent' ? ' to ' + e.sent_to : ''}`);
  return bits;
}
function replyText(e, userName) {
  const first = String(userName || '').split(' ')[0] || 'there', what = e.item_name || e.description || 'your order', amt = `${e.amount} ${e.currency || ''}`.trim(), when = dshort(e.occurred_at);
  const inv = e.invoice_number ? ` (invoice ${e.invoice_number})` : '';
  if (e.type === 'payment_failed') return `Hi ${first}, your payment of ${amt} on ${when} for ${what}${inv} did not go through${e.failure_reason ? ' (' + (FAIL[e.failure_reason] || e.failure_reason).toLowerCase() + ')' : ''}. Please try again with another card or payment method.`;
  if (e.type === 'refunded') return `Hi ${first}, we refunded ${amt} for ${what}${inv} on ${when}.`;
  const rc = e.receipt_status === 'sent' ? ` We emailed the receipt on ${dshort(e.receipt_sent_at)}${e.sent_to ? ' to ' + e.sent_to : ''}.` : e.receipt_status === 'not_sent' || e.receipt_status === 'failed' ? ' The receipt email did not reach you, so we are sending it again.' : '';
  return `Hi ${first}, we received your payment of ${amt} on ${when} for ${what}${inv}.${rc}`;
}
function payRow(e, wide, idx) {
  const rc = receiptText(e);
  return `<div class="evrow pay ${e.status === 'failed' ? 'failed' : ''}"><div class="payhead"><b>${esc(e.item_name || e.description || String(e.type).replace(/_/g, ' '))}</b>${e.item_type && e.item_type !== 'plan' ? ' ' + chip(ITYPE[e.item_type] || e.item_type) : ''}</div>
    <div class="paymain"><span class="amt">${money(e.amount, e.currency)}</span> ${chip(PAYLABEL[e.type] || e.status, EV_TONE[e.status])} <span class="evmeta">${dtime(e.occurred_at)}</span></div>
    <div class="evmeta">${[e.invoice_number ? 'Invoice ' + esc(e.invoice_number) : '', e.document_number ? 'Receipt ' + esc(e.document_number) : '', e.payment_method_type && e.payment_method_type !== 'none' ? 'Paid by ' + esc(e.payment_method_type.replace(/_/g, ' ')) : ''].filter(Boolean).join(' · ')}</div>
    ${e.failure_reason ? `<div class="evmeta" style="color:var(--crit)">Why it failed: ${esc(FAIL[e.failure_reason] || e.failure_reason)}</div>` : ''}
    <div class="evmeta ${rc.length ? '' : 'dim'}">${rc.length ? rc.map(esc).join(' · ') : 'The app did not say whether a receipt was sent.'}</div>
    ${isWriter() ? `<button class="btn sm" data-ins="${idx}">Use in reply</button>` : ''}</div>`;
}
function billingView(d, wide) {
  const b = d.summary || {}, ev = d.events || [], pays = ev.filter(isPay), other = ev.filter((e) => !isPay(e));
  const burl = safeUrl(b.billing_admin_url), u = S.detail?.user;
  S.ins = pays.map((e) => replyText(e, u?.name));
  const lastPay = pays.find((e) => e.status === 'paid'), lastAt = b.last_payment_at || lastPay?.occurred_at, lastAmt = lastPay ? money(lastPay.amount, lastPay.currency) : '';
  const total = b.total_paid !== undefined ? b.total_paid : pays.filter((e) => e.status === 'paid').reduce((t, e) => t + Number(e.amount || 0), 0).toFixed(2);
  const shown = wide || S.payAll ? pays : pays.slice(0, 5);
  const due = Number(b.amount_due) > 0;
  return `<div class="glance">
      <div><span>Plan</span><b>${esc(b.plan || 'None')}</b>${b.plan_status ? chip(b.plan_status, PLAN_TONE[b.plan_status]) : ''}</div>
      <div class="${due ? 'due' : ''}"><span>Amount due now</span><b>${money(b.amount_due || '0.00', b.currency)}</b></div>
      <div><span>Last payment</span><b>${lastAt ? dshort(lastAt) : 'None yet'}</b>${lastAmt ? `<small>${lastAmt}</small>` : ''}</div>
      <div><span>Total paid</span><b>${money(total, b.currency)}</b></div>
      <div><span>Next renewal</span><b>${b.next_renewal_at ? dshort(b.next_renewal_at) : 'None'}</b>${b.billing_period && b.billing_period !== 'none' ? `<small>${esc(b.billing_period)}</small>` : ''}</div>
      <div><span>Pays by</span><b>${esc((b.payment_method_type || 'none').replace(/_/g, ' '))}</b><small>type only, never card details</small></div></div>
    ${(b.items || []).length ? `<h3 class="subh">What they have paid for</h3>${(b.items || []).map((i) => `<div class="evrow"><div><b>${esc(i.name)}</b> ${chip(ITYPE[i.type] || i.type)} ${chip(i.status, PLAN_TONE[i.status] ?? (i.status === 'active' ? 'ok' : ''))}</div>
      <div class="evmeta">${money(i.price, i.currency)}${i.period ? ' · ' + esc(String(i.period).replace('_', ' ')) : ''}${i.purchased_at ? ' · since ' + dshort(i.purchased_at) : ''}${i.expires_at ? ' · access until ' + dshort(i.expires_at) : ''}</div></div>`).join('')}` : ''}
    <h3 class="subh">Payments (${pays.length})</h3>
    ${pays.length ? shown.map((e, i) => payRow(e, wide, i)).join('') : '<div class="envnote">No payments recorded yet.</div>'}
    ${!wide && pays.length > 5 ? `<button class="btn sm" data-payall="1">${S.payAll ? 'Show only the last 5' : `Show all ${pays.length} payments`}</button>` : ''}
    ${d.eventsError ? '<div class="envnote" style="color:var(--crit)">The app did not return its payment list, so only the summary above is shown.</div>' : ''}
    ${other.length ? `<h3 class="subh">Other billing activity</h3>${other.map((e) => `<div class="evrow"><div>${esc(e.description || String(e.type).replace(/_/g, ' '))} ${chip(String(e.type).replace(/_/g, ' '))}</div><div class="evmeta">${dtime(e.occurred_at)}${e.amount && Number(e.amount) ? ' · ' + money(e.amount, e.currency) : ''}${e.invoice_number ? ' · ' + esc(e.invoice_number) : ''}</div>${receiptText(e).length ? `<div class="evmeta">${receiptText(e).map(esc).join(' · ')}</div>` : ''}</div>`).join('')}` : ''}
    <div class="envnote">Everything here is read only. To refund, retry or change a payment, use <b>Escalate to app admin</b> on the ticket.${burl ? ` <span class="opt">Optional: if you have your own access to that app, <a href="${esc(burl)}" target="_blank" rel="noopener noreferrer">open this user's billing there</a>.</span>` : ''}</div>`;
}
const AEV = { signup: 'Sign-up', sign_in: 'Sign-in', sign_out: 'Sign-out', sign_in_failed: 'Sign-in failed', action: 'Action', error: 'Error', plan_change: 'Plan', payment: 'Payment', ticket: 'Support', other: 'Other' };
function activityView(d) {
  const ev = d.events || [];
  return ev.length ? ev.map((e) => `<div class="evrow"><div>${chip(AEV[e.type] || e.type, e.outcome === 'failed' || e.type === 'error' || e.type === 'sign_in_failed' ? 'bad' : '')} ${esc(e.summary || '')}</div>
    <div class="evmeta">${dtime(e.occurred_at)}${e.area ? ' · ' + esc(e.area) : ''}${e.device ? ' · ' + esc(e.device) : ''}${e.country ? ' · ' + esc(e.country) : ''}</div></div>`).join('')
    + `<div class="envnote">Showing ${ev.length} event${ev.length === 1 ? '' : 's'}, exactly as the app sent them. Nexus does not filter or hide any. Times are in your own time zone. No IP addresses or exact locations.</div>` : '<div class="envnote">No recent activity.</div>';
}
const pretty = (k) => { const s = String(k).replace(/[_-]+/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1); };
const cell = (v) => v === null || v === undefined || v === '' ? '\u2014' : typeof v === 'object' ? JSON.stringify(v) : String(v);
// Apps describe a section in slightly different ways (columns as text or objects, "rows" or "items", layout missing). Accept all of them.
function normSection(x) {
  const s = Object.assign({}, x);
  s.title = x.title || x.name || (x.id ? pretty(x.id) : 'Details');
  const list = (v) => (Array.isArray(v) ? v : []);
  s.layout = x.layout || (x.rows ? 'table' : x.metrics ? 'metrics' : x.events ? 'timeline' : 'summary');
  if (s.layout === 'table' || s.layout === 'list') {
    s.layout = 'table';
    s.rows = list(x.rows).length ? list(x.rows) : list(x.items).length ? list(x.items) : list(x.data);
    let cols = list(x.columns).map((c) => (typeof c === 'string' ? { key: c, label: pretty(c) } : { key: c.key ?? c.id ?? c.name ?? c.field, label: c.label ?? c.title ?? pretty(c.key ?? c.id ?? c.name ?? c.field) })).filter((c) => c.key !== undefined);
    if (!cols.length) { const keys = []; s.rows.slice(0, 20).forEach((r) => Object.keys(r && typeof r === 'object' ? r : {}).forEach((k) => { if (!keys.includes(k) && k !== 'id') keys.push(k); })); cols = keys.map((k) => ({ key: k, label: pretty(k) })); }
    s.columns = cols;
  } else if (s.layout === 'summary') {
    let items = list(x.items).length ? list(x.items) : list(x.fields);
    if (!items.length && list(x.rows).length) { // rows that are not label/value pairs are really a table
      if (x.rows.every((r) => r && 'label' in r && 'value' in r)) items = x.rows; else return normSection(Object.assign({}, x, { layout: 'table' }));
    }
    s.items = items;
  } else if (s.layout === 'metrics') s.metrics = list(x.metrics).length ? x.metrics : list(x.items);
  else if (s.layout === 'timeline') s.events = list(x.events).length ? x.events : list(x.items).length ? x.items : list(x.rows);
  return s;
}
function sectionsView(d) {
  const secs = (d.sections || []).map(normSection);
  if (!secs.length) return '<div class="envnote">This app has no extra sections for this user.</div>';
  return secs.map((x) => {
    let body = '';
    if (x.layout === 'summary') body = x.items.length ? `<dl>${x.items.map((i) => `<dt>${esc(i.label)}</dt><dd>${esc(cell(i.value))}</dd>`).join('')}</dl>` : '';
    else if (x.layout === 'metrics') body = x.metrics.length ? `<div class="metrics">${x.metrics.map((m) => `<div><b>${esc(cell(m.value))}${m.unit ? ` <small>${esc(m.unit)}</small>` : ''}</b><span>${esc(m.label)}</span></div>`).join('')}</div>` : '';
    else if (x.layout === 'table') body = x.rows.length ? `<div class="tscroll"><table class="mini"><thead><tr>${x.columns.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${x.rows.slice(0, 50).map((r) => `<tr class="${TONE[r.status] || ''}">${x.columns.map((c) => `<td>${esc(cell(r[c.key]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '';
    else if (x.layout === 'timeline') body = x.events.map((e) => `<div class="evrow"><div><b>${esc(e.title)}</b></div><div class="evmeta">${dtime(e.at)}${e.detail ? ' \u00b7 ' + esc(e.detail) : ''}</div></div>`).join('');
    else body = '<div class="envnote">This layout is not supported yet.</div>';
    if (!body.replace(/<[^>]*>/g, '').trim()) body = '<div class="secempty">The app sent no entries for this section.</div>';
    const au = safeUrl(x.admin_url);
    return `<h3 class="subh">${esc(x.title)}</h3>${body}${au ? `<div class="envnote"><a href="${esc(au)}" target="_blank" rel="noopener noreferrer">Open in the app</a></div>` : ''}`;
  }).join('') + '<div class="envnote">Read only. Nexus shows exactly what the app sends and adds nothing to it.</div>';
}
async function ensurePtab() {
  const u = S.detail?.user; if (!u || S.ptab === 'info') return;
  const key = u.id + '|' + S.ptab; if (S.pdata[key]) return;
  S.pdata[key] = { loading: true }; renderPanel();
  try { S.pdata[key] = await api('GET', `/users/${encodeURIComponent(u.id)}/${S.ptab}`); }
  catch (e) { S.pdata[key] = { error: e.message }; }
  if (S.detail?.user?.id === u.id) renderPanel();
}
function renderPanel() {
  const d = S.detail, el = $('#panel');
  if (!d) { el.innerHTML = '<h2>User</h2><div class="empty" style="padding:20px 0"><b>No user yet</b>Open a ticket to see who wrote it, what they pay for and what they did.</div>'; return; }
  const t = d.ticket, u0 = d.user, u = u0, a = appBy(t.app), caps = Array.isArray(a.health?.capabilities) ? a.health.capabilities : null;
  if (!u0) { el.innerHTML = '<h2>User</h2><div class="empty" style="padding:20px 0">This ticket has no user id, so the Nexus cannot look the person up.</div>' + (d.userError ? `<div class="envnote" style="color:var(--crit)">${esc(d.userError)}</div>` : ''); return; }
  const canAct = isWriter() && (!caps || caps.includes('users.actions') || caps.includes('actions'));
  const tabs = [['info', 'Profile']]; if (caps?.includes('billing')) tabs.push(['billing', 'Billing']); if (caps?.includes('activity')) tabs.push(['activity', 'Activity']); if (caps?.includes('sections')) tabs.push(['sections', 'Data']);
  if (!tabs.some((x) => x[0] === S.ptab)) S.ptab = 'info';
  const missing = caps ? ['billing', 'activity', 'sections'].filter((c) => !caps.includes(c)) : [];
  let body;
  if (S.ptab === 'info') body = `${u.stub ? `<div class="usererr"><b>${esc(a.name)} did not give this user's details.</b><div>${esc(d.userError || 'No reason was returned.')}</div><div class="evmeta">Billing, activity and app data below may still load. Usually the app's API key cannot read users, or the app has no such user. Check the key under Apps.</div><button class="btn sm" data-retryuser="1">Try again</button></div>` : ''}<dl><dt>App</dt><dd>${esc(a.name)}</dd><dt>Plan</dt><dd>${esc(u.plan)}</dd><dt>Account</dt><dd>${esc(u.accountStatus)}</dd>${u.accountType === 'guest' ? '<dt>Type</dt><dd>Guest. Has not created an account yet. Billing and activity still load.</dd>' : ''}
    <dt>Joined</dt><dd>${u.createdAt ? new Date(u.createdAt).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : ''}</dd><dt>Last active</dt><dd>${u.lastActiveAt ? rel(u.lastActiveAt) + ' ago' : ''}</dd></dl>
  ${canAct ? '<div class="btnrow"><button class="btn" data-act="resend_verification">Resend verification</button><button class="btn" data-act="send_password_reset">Send password reset</button></div>'
    : `<div class="envnote">${isWriter() ? esc(a.name) + ' does not offer user actions through its API yet.' : ''}</div>`}
  ${safeUrl(u.adminUrl) ? `<div class="envnote opt" style="margin-top:8px">Optional shortcut, only if you have your own access to ${esc(a.name)}: <a href="${esc(safeUrl(u.adminUrl))}" target="_blank" rel="noopener noreferrer">open this user in the app</a>. Everything support needs is shown here in the Nexus.</div>` : ''}
  ${missing.length ? `<div class="envnote" style="margin-top:8px">${esc(a.name)} does not share ${missing.map((m) => ({ billing: 'billing', activity: 'activity history', sections: 'app data' })[m]).join(', ')} yet.</div>` : ''}
  <h2 style="margin-left:0;margin-top:18px">Other tickets from this user</h2>
  ${d.otherTickets.length ? d.otherTickets.map((o) => `<button class="otherT" data-id="${esc(o.id)}"><div style="font-weight:500">${esc(o.subject)}</div><div style="font-size:12px;color:var(--muted)">${o.status} · ${rel(o.updatedAt)} ago</div></button>`).join('') : '<div style="color:var(--muted);font-size:13px">None.</div>'}`;
  else {
    const r = S.pdata[u.id + '|' + S.ptab];
    body = !r || r.loading ? '<div class="envnote">Loading from ' + esc(a.name) + '…</div>' : r.error ? `<div class="envnote" style="color:var(--crit)">${esc(r.error)}</div>` : r.available === false ? `<div class="envnote">${esc(r.reason)}</div>`
      : S.ptab === 'billing' ? billingView(r) : S.ptab === 'activity' ? activityView(r) : sectionsView(r);
  }
  el.innerHTML = `<div style="display:flex;align-items:center"><h2 style="margin-left:0">User</h2><button class="btn sm closep" id="closep" style="margin-left:auto">Close</button></div>
  <div class="prof"><div class="av">${esc((u.name || '?').split(' ').map((p) => p[0]).join('').slice(0, 2))}</div><div><b>${esc(u.name)}</b> ${acctChip(u)}<div class="mono" style="color:var(--muted)">${esc(u.email)}</div></div></div>
  ${tabs.length > 1 ? `<div class="ptabs" role="tablist" aria-label="User information">${tabs.map(([k, l]) => `<button class="ptab" role="tab" data-ptab="${k}" aria-selected="${S.ptab === k}">${l}</button>`).join('')}</div>` : ''}
  ${S.ptab !== 'info' ? '<div class="fullrow"><button class="btn sm" data-full="1">Open full view</button> <button class="btn sm" data-refresh="1">Refresh</button></div>' : ''}
  ${body}`;
  ensurePtab();
}
function renderAll() { renderRail(); renderTabs(); renderList(); renderThread(); renderPanel(); renderNav(); }

/* ---------- inbox actions ---------- */
async function openTicket(id) {
  if (S.sel && $('#draft')) S.drafts[S.sel] = $('#draft').value;
  S.sel = id; document.body.classList.add('show-thread');
  await loadDetail(); renderList(); renderThread(); renderPanel();
}
async function send() {
  const t = S.detail?.ticket; if (!t) return;
  const text = $('#draft').value.trim(); if (!text) { toast('Write a message first.'); return; }
  const btn = $('#send'); btn.disabled = true; btn.textContent = 'Sending…';
  const r = await attempt(() => api('POST', `/tickets/${encodeURIComponent(t.id)}/messages`, { type: S.mode, text, key: crypto.randomUUID() }));
  if (!r) { btn.disabled = false; btn.textContent = S.mode === 'note' ? 'Add note' : 'Send reply'; return; }
  S.drafts[t.id] = ''; toast(S.mode === 'note' ? 'Note added.' : 'Reply sent through ' + appBy(t.app).name + '.');
  await Promise.all([loadTickets(), loadDetail()]); renderAll();
}
async function patch(fields) {
  const t = S.detail?.ticket; if (!t) return;
  if (await attempt(() => api('PATCH', `/tickets/${encodeURIComponent(t.id)}`, fields))) { toast('Ticket updated.'); await Promise.all([loadTickets(), loadDetail()]); renderAll(); }
}

/* ---------- events ---------- */
document.addEventListener('click', async (e) => {
  const T = e.target;
  if (T.closest('[data-clearq]')) { await clearSearch(); return; }
  if (T.closest('.mgroup')) return; // choosing light, dark or system keeps the menu open
  const mt = T.closest('[data-menu]');
  document.querySelectorAll('.menu').forEach((m) => { if (!mt || m.id !== 'menu-' + mt.dataset.menu) { m.hidden = true; const b = document.querySelector(`[data-menu="${m.id.slice(5)}"]`); if (b) b.setAttribute('aria-expanded', 'false'); } });
  if (mt) { const m = $('#menu-' + mt.dataset.menu); m.hidden = !m.hidden; mt.setAttribute('aria-expanded', String(!m.hidden)); return; }
  const app = T.closest('[data-app]');
  if (app) {
    const k = app.dataset.app;
    if (!k) S.apps.clear(); else if (e.shiftKey || e.metaKey || e.ctrlKey) { S.apps.has(k) ? S.apps.delete(k) : S.apps.add(k); } else { const only = S.apps.size === 1 && S.apps.has(k); S.apps.clear(); if (!only) S.apps.add(k); }
    renderRail(); renderTabs(); renderList(); return;
  }
  const v = T.closest('[data-view]'); if (v) { setView(v.dataset.view); return; }
  const tab = T.closest('[data-status]'); if (tab) { S.status = tab.dataset.status; renderTabs(); renderList(); return; }
  const tk = T.closest('[data-ticket]'); if (tk) { await gotoTicket(tk.dataset.ticket); return; }
  const row = T.closest('[data-id]'); if (row) { openTicket(row.dataset.id); return; }
  const us = T.closest('[data-user]'); if (us) { S.q = us.dataset.user; $('#q').value = S.q; S.apps.clear(); S.status = 'all'; await loadTickets(); setView('inbox'); const f = visible()[0]; if (f) await openTicket(f.id); else renderAll(); return; }
  const mode = T.closest('[data-mode]'); if (mode) { if ($('#draft')) S.drafts[S.sel] = $('#draft').value; S.mode = mode.dataset.mode; renderThread(); $('#draft').focus(); return; }
  if (T.closest('[data-retryuser]')) { await loadDetail(); renderAll(); return; }
  if (T.closest('[data-payall]')) { S.payAll = !S.payAll; renderPanel(); return; }
  const ins = T.closest('[data-ins]'); if (ins) { const txt = S.ins?.[Number(ins.dataset.ins)]; if (txt) { document.querySelectorAll('.overlay').forEach((o) => o.remove()); const cur = S.drafts[S.sel] || ''; S.drafts[S.sel] = cur ? cur + '\n\n' + txt : txt; S.mode = 'reply'; renderThread(); document.body.classList.remove('show-panel'); const dr = $('#draft'); if (dr) dr.focus(); toast('Added to your reply. Check it before you send.'); } return; }
  if (T.closest('[data-refresh]')) { const u = S.detail?.user; if (u) { delete S.pdata[u.id + '|' + S.ptab]; try { S.pdata[u.id + '|' + S.ptab] = await api('GET', `/users/${encodeURIComponent(u.id)}/${S.ptab}?refresh=1`); } catch (e) { toast(e.message); } renderPanel(); } return; }
  if (T.closest('[data-full]')) { const u = S.detail?.user, r = u && S.pdata[u.id + '|' + S.ptab]; if (r && !r.loading && !r.error && r.available !== false) { const title = ({ billing: 'Billing', activity: 'Activity', sections: 'App data' })[S.ptab] + ' for ' + u.name; const o = modal(title, `<div class="fullbody">${S.ptab === 'billing' ? billingView(r, true) : S.ptab === 'activity' ? activityView(r) : sectionsView(r)}</div>`); o.querySelector('.dialog').classList.add('wide'); } return; }
  const pt = T.closest('[data-ptab]'); if (pt) { S.ptab = pt.dataset.ptab; renderPanel(); return; }
  const act = T.closest('[data-act]');
  if (act && S.detail?.user) { const r = await attempt(() => api('POST', `/users/${encodeURIComponent(S.detail.user.id)}/actions`, { action: act.dataset.act })); if (r) toast('Done. The app was asked to ' + act.dataset.act.replace(/_/g, ' ') + '.'); return; }
  const d = T.closest('[data-do]'); if (d) { const i = d.dataset.do.indexOf(':'); doAction(i < 0 ? d.dataset.do : d.dataset.do.slice(0, i), i < 0 ? '' : d.dataset.do.slice(i + 1)); return; }
  if (T.id === 'send') send();
  if (T.id === 'back') document.body.classList.remove('show-thread');
  if (T.id === 'details') document.body.classList.add('show-panel');
  if (T.id === 'closep') document.body.classList.remove('show-panel');
  if (T.id === 'escalate') openEscalate();
  if (T.id === 'sim') simulate();
});
async function gotoTicket(id) {
  S.q = ''; $('#q').value = ''; S.apps.clear(); S.status = 'all'; S.pri = ''; S.ass = ''; await loadTickets(); setView('inbox'); await openTicket(id); renderAll();
}
document.addEventListener('change', async (e) => {
  const id = e.target.id;
  if (id === 'fPri') { S.pri = e.target.value; renderList(); }
  if (id === 'fAss') { S.ass = e.target.value; renderList(); }
  if (id === 'sStatus') patch({ status: e.target.value });
  if (id === 'sPri') patch({ priority: e.target.value });
  if (id === 'sAss') patch({ assignee: e.target.value || null });
  if (id === 'canned' && e.target.value !== '') { const b = $('#draft'); b.value = (b.value ? b.value + '\n' : '') + canned()[+e.target.value][1]; e.target.value = ''; b.focus(); }
  if (id.startsWith('es-')) { if (await attempt(() => api('PATCH', '/escalations/' + id.slice(3), { status: e.target.value }))) { toast(id.slice(3) + ' updated.'); await loadEscs(); setView('escalations'); } }
  if (id === 'efs') { ef.status = e.target.value; $('#etbody').innerHTML = escRows(); }
  if (id === 'efa') { ef.app = e.target.value; $('#etbody').innerHTML = escRows(); }
  if (id === 'uapp') { uf.app = e.target.value; loadUsers(); }
  if (id === 'utype') { uf.type = e.target.value; loadUsers(); }
  if (id === 'aapp') { af.app = e.target.value; $('#atbody').innerHTML = auditRows(); }
});
let qTimer;
async function runSearch() { await loadTickets(); if (S.view !== 'inbox') await setView('inbox'); renderTabs(); renderList(); }
async function clearSearch() { S.q = ''; $('#q').value = ''; await runSearch(); }
$('#q').addEventListener('input', (e) => { S.q = e.target.value; clearTimeout(qTimer); qTimer = setTimeout(runSearch, 250); });
$('#q').addEventListener('keydown', async (e) => {
  if (e.key === 'Enter') { e.preventDefault(); clearTimeout(qTimer); await runSearch(); const f = visible()[0]; if (f) await openTicket(f.id); }
  if (e.key === 'Escape') { e.preventDefault(); await clearSearch(); e.target.blur(); }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'draft') S.drafts[S.sel] = e.target.value;
  if (e.target.id === 'uq') { uf.q = e.target.value; clearTimeout(loadUsers.h); loadUsers.h = setTimeout(loadUsers, 250); }
  if (e.target.id === 'aq') { af.q = e.target.value; $('#atbody').innerHTML = auditRows(); }
});
document.addEventListener('keydown', (e) => {
  if (!S.me) return;
  if (e.key === 'Escape') document.querySelectorAll('.menu').forEach((m) => { m.hidden = true; });
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.id === 'draft') { e.preventDefault(); send(); return; }
  if (typing || S.view !== 'inbox') return;
  if (e.key === '/') { e.preventDefault(); $('#q').focus(); }
  if (e.key === 'j' || e.key === 'k') {
    const list = visible(); if (!list.length) return;
    let i = list.findIndex((t) => t.id === S.sel); i = e.key === 'j' ? Math.min(list.length - 1, i + 1) : Math.max(0, i - 1);
    openTicket(list[i].id).then(() => document.querySelector('.row[aria-current="true"]')?.scrollIntoView({ block: 'nearest' }));
  }
});
async function simulate() {
  const keys = S.boot.apps.filter((a) => a.mock && a.enabled && a.key !== 'saf').map((a) => a.key);
  const r = await attempt(() => api('POST', '/dev/simulate/' + keys[Math.floor(Math.random() * keys.length)]));
  if (r) { toast('Pretend app created: ' + r.subject); S.status = 'open'; await new Promise((ok) => setTimeout(ok, 700)); await refresh(); }
}

/* ---------- pages ---------- */
const head = (title, sub, extra) => `<div class="ph"><h1>${title}</h1><span class="sub2">${sub || ''}</span><span class="sp"></span>${extra || ''}</div>`;
const appOpts = (sel) => '<option value="">All apps</option>' + S.boot.apps.filter((a) => a.enabled).map((a) => `<option value="${a.key}" ${a.key === sel ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
const uf = { q: '', app: '', type: '' }, af = { q: '', app: '' }, ef = { status: 'open', app: '' };
let USERS = [], AUDIT = [];

const NAV = [['inbox', 'Inbox'], ['escalations', 'Escalations'], ['overview', 'Overview'], ['users', 'Users'], ['apps', 'Apps'], ['audit', 'Audit log'], ['team', 'Team', 'admin'], ['outbox', 'Outbox', 'admin'], ['settings', 'Settings']];
const NARROW = matchMedia('(max-width:820px)');
const primaryKeys = () => (NARROW.matches ? ['inbox', 'escalations'] : ['inbox', 'escalations', 'overview', 'users']);
NARROW.addEventListener('change', () => { if (S.me) renderNav(); });
const CHEV = '<svg class="chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function renderNav() {
  const n = S.tickets.filter((t) => t.status === 'open').length, e = S.escs.filter((x) => x.status !== 'resolved').length;
  const items = NAV.filter((x) => !x[2] || isAdmin()), prim = items.filter((x) => primaryKeys().includes(x[0])), more = items.filter((x) => !primaryKeys().includes(x[0]));
  const cur = more.find((x) => x[0] === S.view);
  const count = (k) => (k === 'inbox' ? (n ? `<span class="cnt">${n}</span>` : '') : k === 'escalations' ? (e ? `<span class="cnt hot">${e}</span>` : '') : '');
  $('#views').innerHTML = prim.map(([k, l]) => `<button class="vbtn" data-view="${k}" aria-current="${S.view === k}">${l}${count(k)}</button>`).join('')
    + `<div class="menuwrap"><button class="vbtn morebtn" data-menu="manage" aria-haspopup="menu" aria-expanded="false" aria-current="${!!cur}">${cur ? cur[1] : 'Manage'}${CHEV}</button>
      <div class="menu" id="menu-manage" role="menu" hidden>${more.map(([k, l]) => `<button class="mitem" role="menuitem" data-view="${k}" aria-current="${S.view === k}">${l}</button>`).join('')}</div></div>`;
}
async function setView(v) {
  S.view = v; $('#inbox').hidden = v !== 'inbox'; $('#page').hidden = v === 'inbox'; document.body.classList.remove('show-panel'); renderNav();
  if (v === 'inbox') return;
  $('#page').innerHTML = '<div class="empty">Loading…</div>';
  await attempt(async () => {
    if (v === 'users') USERS = (await api('GET', '/users' + (uf.q ? '?q=' + encodeURIComponent(uf.q) : ''))).users;
    if (v === 'audit') AUDIT = (await api('GET', '/audit')).audit;
    if (v === 'escalations') await loadEscs();
    if (v === 'apps') await refreshApps();
    if (v === 'team') S.team = (await api('GET', '/team')).team;
    if (v === 'outbox') S.outbox = (await api('GET', '/outbox')).emails;
  });
  if (S.view === v) { $('#page').innerHTML = PAGES[v](); $('#page').scrollTop = 0; renderNav(); }
}
async function loadUsers() { USERS = (await api('GET', '/users' + (uf.q ? '?q=' + encodeURIComponent(uf.q) : ''))).users.filter((u) => (!uf.app || u.app === uf.app) && (!uf.type || (uf.type === 'unknown' ? !u.accountType : u.accountType === uf.type))); $('#utbody').innerHTML = userRows(); }

function pageOverview() {
  const T = S.tickets, open = T.filter((t) => t.status === 'open');
  const waiting = open.filter((t) => needsReply(t) && minsSince(t.lastAt) > S.sla * 60);
  const per = S.boot.apps.filter((a) => a.enabled).map((a) => [a, open.filter((t) => t.app === a.key).length]), maxOpen = Math.max(1, ...per.map((p) => p[1]));
  const bars = per.map(([a, n]) => `<div class="bar"><span>${esc(a.name)}</span><div class="tr"><div class="fl" style="width:${n / maxOpen * 100}%;background:hsl(${a.hue} 55% 46%)"></div></div><b class="mono">${n}</b></div>`).join('');
  const VOL = Array.from({ length: 14 }, (_, i) => { const d0 = new Date(); d0.setHours(0, 0, 0, 0); d0.setDate(d0.getDate() - (13 - i)); const d1 = new Date(d0); d1.setDate(d1.getDate() + 1); return T.filter((t) => new Date(t.createdAt) >= d0 && new Date(t.createdAt) < d1).length; });
  const W = 440, H = 130, bw = (W - 30) / 14, mx = Math.max(1, ...VOL);
  const svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="New tickets per day over the last 14 days"><line x1="24" y1="${H - 22}" x2="${W}" y2="${H - 22}" style="stroke:var(--line)"/>
    <text x="0" y="14" font-size="10" style="fill:var(--muted)">${mx}</text><text x="0" y="${H - 24}" font-size="10" style="fill:var(--muted)">0</text>
    ${VOL.map((v, i) => { const h = (H - 34) * v / mx; return `<rect x="${28 + i * bw}" y="${H - 22 - h}" width="${bw - 4}" height="${h}" rx="2" style="fill:${i === 13 ? 'var(--accent)' : 'var(--accent-soft)'};stroke:var(--accent)"><title>${v} new tickets</title></rect>`; }).join('')}
    <text x="28" y="${H - 6}" font-size="10" style="fill:var(--muted)">14 days ago</text><text x="${W}" y="${H - 6}" font-size="10" text-anchor="end" style="fill:var(--muted)">today</text></svg>`;
  const attn = open.filter((t) => t.priority === 'urgent' || t.priority === 'high' || waiting.includes(t)).sort((a, b) => new Date(a.updatedAt) - new Date(b.updatedAt)).slice(0, 6);
  const att = attn.length ? attn.map((t) => `<button class="otherT" data-ticket="${esc(t.id)}"><div style="font-weight:500">${esc(t.subject)}</div><div style="font-size:12px;color:var(--muted)">${dotOf(t.app)} ${esc(appBy(t.app).name)} · ${t.priority} · updated ${rel(t.updatedAt)} ago</div></button>`).join('') : '<div class="empty">Nothing needs attention.</div>';
  const people = [...new Set(S.boot.agents.map((a) => a.email))];
  const work = [...people.map((e) => [agentName(e) === 'you' ? 'You' : agentName(e), T.filter((t) => ['open', 'pending'].includes(t.status) && t.assignee === e).length]), ['Unassigned', T.filter((t) => ['open', 'pending'].includes(t.status) && !t.assignee).length]];
  const mxw = Math.max(1, ...work.map((w) => w[1]));
  const wk = work.map(([l, n]) => `<div class="bar"><span>${esc(l)}</span><div class="tr"><div class="fl" style="width:${n / mxw * 100}%;background:var(--accent)"></div></div><b class="mono">${n}</b></div>`).join('');
  const openEsc = S.escs.filter((e) => e.status !== 'resolved').length;
  return head('Overview', 'Everything across all apps right now') + `<div class="kpis">
    <div class="kpi"><div class="l">Open tickets</div><div class="v">${open.length}</div><div class="d">across ${new Set(open.map((t) => t.app)).size} apps</div></div>
    <div class="kpi"><div class="l">Waiting over ${S.sla} h for a reply</div><div class="v" style="color:${waiting.length ? 'var(--warn)' : 'inherit'}">${waiting.length}</div><div class="d">target set in Settings</div></div>
    <div class="kpi"><div class="l">Open escalations</div><div class="v">${openEsc}</div><div class="d">with app admins</div></div>
    <div class="kpi"><div class="l">Resolved</div><div class="v">${T.filter((t) => t.status === 'resolved').length}</div><div class="d">in the Nexus copy</div></div></div>
  <div class="cols2"><section class="card"><h3>Open tickets by app</h3>${bars}</section><section class="card"><h3>New tickets, last 14 days</h3>${svg}</section></div>
  <div class="cols2"><section class="card"><h3>Needs attention</h3>${att}</section><section class="card"><h3>Workload</h3>${wk}<div class="hint" style="margin:10px 0 0">Open and pending tickets by assignee.</div></section></div>`;
}
const acctChip = (u) => u.accountType === 'guest' ? '<span class="chip2 guest" title="Has not created an account yet">Guest</span>' : u.accountType === 'registered' ? '<span class="chip2 reg" title="Has an account">Registered</span>' : '';
function userRows() {
  const rows = USERS.map((u) => `<tr class="click" data-user="${esc(u.email)}"><td><b style="font-weight:500">${esc(u.name)}</b></td><td class="mono">${esc(u.email)}</td><td>${dotOf(u.app)} ${esc(appBy(u.app).name)}</td><td>${esc(u.plan)}</td><td>${acctChip(u)} ${esc(u.accountStatus)}</td><td>${u.lastActiveAt ? rel(u.lastActiveAt) + ' ago' : ''}</td><td class="mono">${u.ticketCount}</td></tr>`).join('');
  return rows || '<tr><td colspan="7" class="empty">No users match.</td></tr>';
}
const pageUsers = () => head('Users', 'People the Nexus has seen in tickets, across all apps') + `<div class="tbar"><input id="uq" type="search" placeholder="Name or email" aria-label="Search users" value="${esc(uf.q)}"><select id="uapp" aria-label="App">${appOpts(uf.app)}</select><select id="utype" aria-label="Guest or registered"><option value="">Guests and registered</option><option value="guest"${uf.type === 'guest' ? ' selected' : ''}>Guests only</option><option value="registered"${uf.type === 'registered' ? ' selected' : ''}>Registered only</option><option value="unknown"${uf.type === 'unknown' ? ' selected' : ''}>Not stated by the app</option></select></div>
  <div class="tw"><table class="t"><thead><tr><th>Name</th><th>Email</th><th>App</th><th>Plan</th><th>Account</th><th>Last active</th><th>Tickets</th></tr></thead><tbody id="utbody">${userRows()}</tbody></table></div>`;

const ENDPOINTS = [['tickets.list', 'GET /tickets', true], ['tickets.get', 'GET /tickets/{id}', true], ['messages.create', 'POST /tickets/{id}/messages', true], ['tickets.update', 'PATCH /tickets/{id}', true], ['users.get', 'GET /users/{id}', true],
  ['users.search', 'GET /users', true], ['users.tickets', 'GET /users/{id}/tickets', true], ['health', 'GET /health', true], ['users.actions', 'POST /users/{id}/actions', false], ['users.activity', 'GET /users/{id}/activity', false], ['billing', 'GET /users/{id}/billing', false], ['sections', 'GET /users/{id}/sections', false]];
function pageApps() {
  const apps = S.boot.apps, hasDemo = apps.some((a) => a.mock);
  const cards = apps.map((a) => {
    const h = a.health, caps = Array.isArray(h?.capabilities) ? h.capabilities : [], ok = h?.ok, slow = h && h.latencyMs > 1000;
    const stat = !a.enabled ? '<span class="status st-off">Paused</span>' : !a.configured ? '<span class="status st-off">Not configured</span>' : !h ? '<span class="status st-off">Not checked</span>' : !ok ? '<span class="status st-bad">Unreachable</span>' : slow ? '<span class="status st-warn">Slow</span>' : '<span class="status st-ok">Healthy</span>';
    const eps = ENDPOINTS.map(([c, l, req]) => { const has = caps.includes(c); return `<span class="${has ? 'y' : req ? 'n' : 'o'}">${has ? 'OK' : req ? 'Miss' : 'n/a'}</span><span>${esc(l)}${req ? '' : ' (optional)'}</span>`; }).join('');
    const ready = ENDPOINTS.filter((e) => caps.includes(e[0])).length;
    return `<section class="card"><div style="display:flex;align-items:center;gap:8px">${dotOf(a.key)}<b>${esc(a.name)}</b><span style="margin-left:auto">${stat}</span></div>
      <dl style="margin-top:10px"><dt>Support API</dt><dd class="mono" style="word-break:break-all">${esc(a.baseUrl || 'not set')}</dd><dt>API key</dt><dd class="mono">${esc(a.keyHint || 'not set')}</dd>
      <dt>Webhook URL</dt><dd class="mono" style="word-break:break-all">${esc(a.webhookUrl)}</dd><dt>Latency</dt><dd>${h ? h.latencyMs + ' ms' : 'unknown'}</dd>
      <dt>Last webhook</dt><dd>${h?.lastWebhookAt ? rel(h.lastWebhookAt) + ' ago' : 'none yet'}</dd><dt>Last sync</dt><dd>${a.lastSync ? rel(a.lastSync) + ' ago' : 'never'}</dd>
      ${h?.status ? `<dt>App status</dt><dd>${chip(h.status.state, h.status.state === 'operational' ? 'ok' : h.status.state === 'outage' ? 'bad' : 'warn')} ${esc(h.status.message || '')}</dd>` : ''}${a.missingUsers ? `<dt>User details</dt><dd style="color:var(--crit)">Missing for ${a.missingUsers} user(s).${a.lastUserError ? ' Last reason: ' + esc(a.lastUserError) : ''}</dd>` : ''}<dt>Spec coverage</dt><dd>${ready} of ${ENDPOINTS.length} endpoints</dd>${h?.error ? `<dt>Problem</dt><dd style="color:var(--crit)">${esc(h.error)}</dd>` : ''}${h?.syncError ? `<dt>Ticket sync problem</dt><dd style="color:var(--crit)">${esc(h.syncError)}</dd>` : h?.syncCount !== null && h?.syncCount !== undefined ? `<dt>Tickets loaded</dt><dd>${h.syncCount} on the last sync</dd>` : ''}</dl>
      <details><summary>Endpoint checklist</summary><div class="ep">${eps}</div></details>
      ${isAdmin() ? `<div class="btnrow"><button class="btn sm" data-do="test:${a.key}">Test connection</button><button class="btn sm" data-do="syncnow:${a.key}">Sync tickets now</button><button class="btn sm" data-do="editapp:${a.key}">Edit or replace key</button><button class="btn sm" data-do="secret:${a.key}">Webhook secret</button></div>` : ''}</section>`;
  }).join('');
  const empty = `<section class="card" style="grid-column:1/-1"><h3>No applications yet</h3><p style="margin:6px 0 12px;color:var(--muted)">Add each application by entering the Support API address and the API key its team issued. You can add more at any time.</p>${isAdmin() ? '<button class="btn primary" data-do="addapp">Add your first application</button>' : 'Ask an admin to add one.'}</section>`;
  const demoNote = hasDemo && isAdmin() ? `<div class="card" style="margin-bottom:12px;display:flex;gap:12px;align-items:center"><div style="flex:1"><b>Demo applications are shown.</b> They are pretend apps with sample tickets so you can try the console. Remove them when you connect your real applications.</div><button class="btn" data-do="removedemo">Remove demo apps</button></div>` : '';
  return head('Applications', 'Every application is reached through the same Support API', isAdmin() ? '<button class="btn primary" data-do="addapp">Add application</button>' : '') + demoNote + `<div class="appgrid">${apps.length ? cards : empty}</div>`;
}
function auditRows() {
  const q = af.q.trim().toLowerCase();
  const rows = AUDIT.filter((r) => (!af.app || r.app === af.app) && (!q || (r.who + ' ' + r.action + ' ' + r.ref).toLowerCase().includes(q))).map((r) => `<tr><td class="mono">${full(r.at)}</td><td>${esc(r.who)}</td><td>${r.app ? dotOf(r.app) + ' ' + esc(appBy(r.app).name) : '<span style="color:var(--muted)">Nexus</span>'}</td><td>${esc(r.action)}</td><td class="mono">${esc(r.ref)}</td></tr>`).join('');
  return rows || '<tr><td colspan="5" class="empty">No entries.</td></tr>';
}
const pageAudit = () => head('Audit log', 'Who did what, in which app. Kept in the Nexus database.') + `<div class="tbar"><input id="aq" type="search" placeholder="Search person, action or ticket" aria-label="Search audit log" value="${esc(af.q)}"><select id="aapp" aria-label="App">${appOpts(af.app)}</select></div>
  <div class="tw"><table class="t"><thead><tr><th>When</th><th>Who</th><th>App</th><th>Action</th><th>Ticket</th></tr></thead><tbody id="atbody">${auditRows()}</tbody></table></div>`;

function pageTeam() {
  const rows = (S.team || []).map((a) => `<tr><td><b style="font-weight:500">${esc(a.name)}</b>${a.id === S.me.id ? ' <span class="pill">you</span>' : ''}${a.active ? '' : ' <span class="pill">locked</span>'}</td><td class="mono">${esc(a.email)}</td><td>${a.role}</td><td>${a.apps === '*' ? 'All apps' : esc(a.apps.map((k) => appBy(k).name).join(', '))}</td><td>${a.lastLogin ? rel(a.lastLogin) + ' ago' : 'never'}</td>
    <td>${a.id === S.me.id ? '' : `<div class="btnrow" style="margin:0"><button class="btn sm" data-do="teamedit:${a.id}">Edit</button><button class="btn sm" data-do="teamreset:${a.id}">Reset password</button><button class="btn sm" data-do="teamlock:${a.id}:${a.active ? 0 : 1}">${a.active ? 'Lock' : 'Unlock'}</button></div>`}</td></tr>`).join('');
  const P = [['Read tickets and users', 'Yes', 'Yes', 'Yes'], ['Reply, add notes, change tickets', 'Yes', 'Yes', 'No'], ['Escalate to an app admin', 'Yes', 'Yes', 'No'], ['Send any address as the escalation recipient', 'Yes', 'No', 'No'], ['Change contacts, team and settings', 'Yes', 'No', 'No']];
  return head('Team and roles', "Support staff sign in here and never see the apps' admin panels", '<button class="btn primary" data-do="invite">Add someone</button>') + `<div class="tw"><table class="t"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Apps they can see</th><th>Last sign-in</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
  <section class="card"><h3>What each role can do</h3><div class="tw" style="border:0"><table class="t"><thead><tr><th></th><th>Admin</th><th>Agent</th><th>Viewer</th></tr></thead><tbody>${P.map((p) => `<tr><td>${esc(p[0])}</td>${p.slice(1).map((v) => `<td class="${v === 'Yes' ? 'yes' : 'no'}">${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`;
}
function pageOutbox() {
  const rows = (S.outbox || []).map((m) => `<tr><td class="mono">${full(m.at)}</td><td>${esc(m.kind)}</td><td class="mono">${esc(m.to_email)}</td><td>${esc(m.subject)}</td><td>${esc(m.status)}</td><td><button class="btn sm" data-do="viewmail:${m.id}">Open</button></td></tr>`).join('');
  return head('Outbox', S.boot.env.smtp ? 'Every email the Nexus sent, with its delivery result' : 'Development mode: emails are stored here and not delivered') + `<div class="tw"><table class="t"><thead><tr><th>When</th><th>Type</th><th>To</th><th>Subject</th><th>Result</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="empty">No emails yet.</td></tr>'}</tbody></table></div>`;
}
function pageSettings() {
  const c = S.boot.settings.contacts, ro = isAdmin() ? '' : 'disabled';
  const rows = S.boot.apps.filter((a) => a.enabled).map((a) => `<tr><td>${dotOf(a.key)} ${esc(a.name)}</td><td><input id="ec-${a.key}-p" value="${esc(c[a.key]?.p || '')}" ${ro} aria-label="Primary admin for ${esc(a.name)}"></td><td><input id="ec-${a.key}-b" value="${esc(c[a.key]?.b || '')}" ${ro} aria-label="Backup admin for ${esc(a.name)}"></td></tr>`).join('');
  const rp = canned().map((r, i) => `<div class="rowline"><div class="tx"><b style="font-weight:500">${esc(r[0])}</b><div style="color:var(--muted);font-size:13px">${esc(r[1])}</div></div><button class="btn sm" data-do="delcanned:${i}">Delete</button></div>`).join('');
  return head('Settings', 'Escalation contacts, targets and your account') + `<div class="setgrid">
    <section class="card"><h3>Response target</h3><div class="field"><label for="sla">Flag a ticket as waiting after (hours)</label><input id="sla" type="number" min="1" max="72" value="${S.sla}" style="max-width:120px"><span class="h">Saved in this browser. Changes the "waiting" tags and the Overview count.</span></div></section>
    <section class="card"><h3>Saved replies</h3>${rp}<div class="field" style="margin-top:10px"><label for="crName">Name</label><input id="crName"></div><div class="field"><label for="crText">Reply text</label><textarea id="crText" rows="3"></textarea></div><button class="btn sm primary" data-do="addcanned">Add saved reply</button><div class="envnote">Saved in this browser only.</div></section></div>
  <section class="card"><h3>Escalation contacts per app</h3><div class="hint">Who can receive an escalation email for each app. Agents can only pick from these; admins can also type another address.${isAdmin() ? '' : ' Only admins can change them.'}</div>
    <div class="tw" style="border:0"><table class="t"><thead><tr><th>App</th><th>Primary admin email</th><th>Backup admin email</th></tr></thead><tbody>${rows}</tbody></table></div>
    <h3 style="margin-top:14px">Starting SLA and TAT by priority</h3><div class="tw" style="border:0"><table class="t"><thead><tr><th>Priority</th><th>Admin must acknowledge within (SLA)</th><th>Issue resolved within (TAT)</th></tr></thead><tbody>${Object.values(S.boot.sev).filter((v) => !v.legacy).map((v) => `<tr><td>${v.label}</td><td>${labelMin(v.sla)}</td><td>${labelMin(v.tat)}</td></tr>`).join('')}</tbody></table></div>
    <div class="chk" style="margin-top:10px"><input type="checkbox" id="rmd" ${S.boot.settings.remind ? 'checked' : ''} ${ro}><label for="rmd">Email a reminder when the SLA or TAT passes without a response</label></div>
    ${isAdmin() ? '<div class="btnrow"><button class="btn primary" data-do="savecontacts">Save contacts and reminders</button></div>' : ''}</section>
  <div class="setgrid"><section class="card"><h3>Your account</h3><dl><dt>Email</dt><dd class="mono">${esc(S.me.email)}</dd><dt>Role</dt><dd>${esc(S.me.role)}</dd></dl>
    <div class="field" style="margin-top:10px"><label for="myName">Display name</label><input id="myName" value="${esc(S.me.name)}" maxlength="60"></div>
    <div class="btnrow"><button class="btn sm primary" data-do="savename">Save name</button><button class="btn sm" data-do="signoutall">Sign out of all devices</button></div>
    <div class="hint" style="margin-top:8px">Use the last button if you signed in on a shared or lost device.</div></section>
    <section class="card"><h3>Change your password</h3><div class="field"><label for="pwOld">Current password</label><input id="pwOld" type="password" autocomplete="current-password"></div><div class="field"><label for="pwNew">New password (10 characters or more)</label><input id="pwNew" type="password" autocomplete="new-password"></div><button class="btn sm primary" data-do="changepw">Change password</button></section>
    <section class="card"><h3>This server</h3><dl><dt>Address</dt><dd class="mono">${esc(S.boot.env.publicUrl)}</dd><dt>Email</dt><dd>${S.boot.env.smtp ? 'Real delivery (SMTP set)' : 'Dev outbox only, nothing is delivered'}</dd><dt>Apps</dt><dd>${S.boot.env.mock ? 'Pretend apps until real ones are set in .env' : 'Real apps'}</dd><dt>Sync every</dt><dd>${S.boot.env.syncSeconds} seconds, plus instant webhooks</dd></dl>
    <div class="envnote">These are set in the .env file next to the server. See the README.</div></section></div>`;
}

/* escalations page */
const until = (iso) => { const m = (new Date(iso) - Date.now()) / 60000; return m >= 0 ? { late: false, text: 'due in ' + fmtDur(m) } : { late: true, text: 'overdue by ' + fmtDur(-m) }; };
function slaState(e) { if (e.ackAt) { const m = (new Date(e.ackAt) - new Date(e.raisedAt)) / 60000, late = new Date(e.ackAt) > new Date(e.slaDue); return { late, text: 'Acknowledged in ' + fmtDur(m) + (late ? ' (late)' : '') }; } const u = until(e.slaDue); return { late: u.late, text: 'Acknowledge ' + u.text }; }
function tatState(e) { if (e.resolvedAt) { const m = (new Date(e.resolvedAt) - new Date(e.raisedAt)) / 60000, late = new Date(e.resolvedAt) > new Date(e.tatDue); return { late, text: 'Resolved in ' + fmtDur(m) + (late ? ' (late)' : '') }; } const u = until(e.tatDue); return { late: u.late, text: 'Resolve ' + u.text }; }
function escRows() {
  const rows = S.escs.filter((e) => !(ef.status === 'open' && e.status === 'resolved') && !(ef.status === 'resolved' && e.status !== 'resolved') && !(ef.app && e.app !== ef.app)).map((e) => {
    const sla = slaState(e), tat = tatState(e), t = S.tickets.find((x) => x.id === e.ticketId);
    return `<tr><td><button class="linkb" data-do="viewesc:${e.id}">${e.id}</button></td><td><span class="pill ${['critical', 'p0'].includes(e.severity) ? 'urgent' : ['high', 'p1'].includes(e.severity) ? 'high' : ''}">${S.boot.sev[e.severity].label}</span></td><td>${dotOf(e.app)} ${esc(appBy(e.app).name)}</td>
      <td style="min-width:200px">${esc(t ? t.subject : e.ticketId)}<div style="font-size:12px;color:var(--muted)">${esc(e.category)} · ${esc(e.impact)}</div></td><td class="mono">${esc(e.to)}</td>
      <td style="color:${sla.late ? 'var(--crit)' : 'inherit'}">${sla.text}<div style="font-size:12px;color:var(--muted)">SLA ${esc(e.slaLabel)}</div></td><td style="color:${tat.late ? 'var(--crit)' : 'inherit'}">${tat.text}<div style="font-size:12px;color:var(--muted)">TAT ${esc(e.tatLabel)}</div></td>
      <td><select id="es-${e.id}" ${isWriter() ? '' : 'disabled'} aria-label="Status of ${e.id}">${Object.entries(S.boot.statusLabels).map(([k, v]) => `<option value="${k}" ${k === e.status ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
      <td><div class="btnrow" style="margin:0">${isWriter() ? `<button class="btn sm" data-do="remind:${e.id}" ${e.status === 'resolved' ? 'disabled' : ''}>Remind</button>` : ''}<button class="btn sm" data-ticket="${esc(e.ticketId)}">Ticket</button></div></td></tr>`;
  }).join('');
  return rows || '<tr><td colspan="9" class="empty">No escalations here.</td></tr>';
}
function pageEscalations() {
  const open = S.escs.filter((e) => e.status !== 'resolved');
  return head('Escalations', 'Issues support has passed to an app admin, with the SLA and TAT chosen when sending') + `<div class="kpis">
    <div class="kpi"><div class="l">Open escalations</div><div class="v">${open.length}</div></div>
    <div class="kpi"><div class="l">Past SLA, not acknowledged</div><div class="v" style="color:${open.some((e) => !e.ackAt && slaState(e).late) ? 'var(--crit)' : 'inherit'}">${open.filter((e) => !e.ackAt && slaState(e).late).length}</div><div class="d">admin has not acknowledged in time</div></div>
    <div class="kpi"><div class="l">Past TAT, not resolved</div><div class="v" style="color:${open.some((e) => tatState(e).late) ? 'var(--crit)' : 'inherit'}">${open.filter((e) => tatState(e).late).length}</div><div class="d">resolution deadline passed</div></div></div>
  <div class="tbar"><select id="efs" aria-label="Status"><option value="open" ${ef.status === 'open' ? 'selected' : ''}>Open</option><option value="resolved" ${ef.status === 'resolved' ? 'selected' : ''}>Resolved</option><option value="all" ${ef.status === 'all' ? 'selected' : ''}>All</option></select><select id="efa" aria-label="App">${appOpts(ef.app)}</select></div>
  <div class="tw"><table class="t"><thead><tr><th>ID</th><th>Severity</th><th>App</th><th>Issue</th><th>Sent to</th><th>SLA</th><th>TAT</th><th>Status</th><th></th></tr></thead><tbody id="etbody">${escRows()}</tbody></table></div>
  <div class="hint" style="color:var(--muted);font-size:12px">The admin normally acknowledges and resolves from the private link in the email. Support can also change the status here. If an SLA or TAT passes with no response, the Nexus emails a reminder automatically.</div>`;
}
const PAGES = { overview: pageOverview, users: pageUsers, apps: pageApps, audit: pageAudit, team: pageTeam, outbox: pageOutbox, settings: pageSettings, escalations: pageEscalations };

/* ---------- dialogs ---------- */
function modal(title, html, okLabel, onOk) {
  const o = document.createElement('div'); o.className = 'overlay';
  o.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h3>${esc(title)}</h3><div>${html}</div><div class="dfoot"><button class="btn" data-m="cancel">${okLabel ? 'Cancel' : 'Close'}</button>${okLabel ? `<button class="btn primary" data-m="ok">${esc(okLabel)}</button>` : ''}</div></div>`;
  o.addEventListener('click', async (ev) => {
    const m = ev.target.dataset && ev.target.dataset.m;
    if (m === 'cancel' || ev.target === o) o.remove();
    if (m === 'ok') { const b = ev.target; b.disabled = true; const r = !onOk ? true : await onOk(o); b.disabled = false; if (r !== false) o.remove(); }
  });
  document.body.appendChild(o); const f = o.querySelector('input,select,textarea'); if (f) f.focus(); return o;
}
const mailBox = (em) => `<div class="mail"><div class="mh"><div><span>To</span>${esc(em.to || '(choose a recipient)')}</div>${em.cc ? `<div><span>Cc</span>${esc(em.cc)}</div>` : ''}<div><span>Subject</span><b style="font-weight:600">${esc(em.subject || '')}</b></div></div><div class="mb">${em.html || ''}</div></div>`;

async function doAction(what, arg) {
  if (what === 'test') { const r = await attempt(() => api('POST', `/apps/${arg}/test`)); if (r) { S.boot.apps = (await api('GET', '/apps')).apps; const a = appBy(arg); toast(a.health?.ok ? `${a.name} answered in ${a.health.latencyMs} ms.` : `${a.name}: ${a.health?.error || 'not reachable'}`); setView('apps'); } }
  if (what === 'syncnow') { toast('Syncing…'); try { const r = await api('POST', `/apps/${arg}/sync`); toast(`${appBy(arg).name}: ${r.synced} tickets loaded.`); } catch (e) { if (e.message !== 'Signed out') toast('Sync failed. See the card for details.'); } await loadTickets(); renderAll(); setView('apps'); }
  if (what === 'addapp') openAddApp();
  if (what === 'editapp') openEditApp(arg);
  if (what === 'secret') { const r = await attempt(() => api('GET', `/apps/${arg}/secret`)); if (r) showSecret(appBy(arg).name, r.webhookUrl, r.webhookSecret, arg); }
  if (what === 'removedemo') modal('Remove demo applications', '<p style="margin:0">This deletes the demo apps and their sample tickets. Your own applications are not touched.</p>', 'Remove demo apps', async () => { if (!await attempt(() => api('POST', '/apps/demo/remove'))) return false; await afterAppChange(); toast('Demo applications removed.'); });
  if (what === 'invite') openInvite();
  if (what === 'teamedit') openEdit(+arg);
  if (what === 'savename') { const r = await attempt(() => api('PATCH', '/me', { name: $('#myName').value })); if (r) { S.me.name = r.me.name; setWho(); toast('Name saved.'); } }
  if (what === 'signoutall') { if (await attempt(() => api('POST', '/sessions/revoke'))) showLogin(); }
  if (what === 'teamreset') { const r = await attempt(() => api('PATCH', '/team/' + arg, { resetPassword: true })); if (r) modal('New temporary password', `<p style="margin:0 0 6px">Give this to the person. They should change it after signing in.</p><div class="codebox">${esc(r.tempPassword)}</div>`); }
  if (what === 'teamlock') { const [id, on] = arg.split(':'); if (await attempt(() => api('PATCH', '/team/' + id, { active: on === '1' }))) setView('team'); }
  if (what === 'viewmail') { const m = S.outbox.find((x) => String(x.id) === arg); if (m) modal(m.subject, `<div style="color:var(--muted);font-size:12px">${esc(m.kind)} · ${esc(m.status)}</div>${mailBox({ to: m.to_email, cc: m.cc, subject: m.subject, html: m.html })}`).querySelector('.dialog').classList.add('wide'); }
  if (what === 'viewesc') { const e = S.escs.find((x) => x.id === arg) || S.detail?.escalations.find((x) => x.id === arg); if (e) modal('Escalation ' + e.id, `<div style="color:var(--muted);font-size:12px">Email as sent</div>${mailBox(e.email)}<h4 style="margin:14px 0 4px;font-size:13px">Timeline</h4>${e.history.map((h) => `<div class="rowline"><span class="mono" style="color:var(--muted);white-space:nowrap">${full(h.t)}</span><span class="tx">${esc(h.text)}</span></div>`).join('')}`).querySelector('.dialog').classList.add('wide'); }
  if (what === 'remind') { const r = await attempt(() => api('POST', `/escalations/${arg}/remind`)); if (r) { toast('Reminder: ' + r.status); await loadEscs(); setView('escalations'); } }
  if (what === 'delcanned') { const l = canned(); l.splice(+arg, 1); localStorage.setItem('nexus.canned', JSON.stringify(l)); setView('settings'); }
  if (what === 'addcanned') { const n = $('#crName').value.trim(), x = $('#crText').value.trim(); if (!n || !x) return toast('Add a name and the reply text.'); localStorage.setItem('nexus.canned', JSON.stringify([...canned(), [n, x]])); setView('settings'); }
  if (what === 'changepw') { if (await attempt(() => api('POST', '/password', { current: $('#pwOld').value, next: $('#pwNew').value }))) { toast('Password changed.'); $('#pwOld').value = ''; $('#pwNew').value = ''; } }
  if (what === 'savecontacts') {
    const contacts = {}; for (const a of S.boot.apps.filter((x) => x.enabled)) contacts[a.key] = { p: $(`#ec-${a.key}-p`).value.trim(), b: $(`#ec-${a.key}-b`).value.trim() };
    const r = await attempt(() => api('PUT', '/settings', { contacts, remind: $('#rmd').checked })); if (r) { S.boot.settings = r.settings; toast('Settings saved.'); }
  }
}
document.addEventListener('change', (e) => { if (e.target.id === 'sla') { S.sla = Math.max(1, Math.min(72, +e.target.value || 4)); localStorage.setItem('nexus.sla', S.sla); toast('Target saved in this browser.'); } });

async function afterAppChange() {
  const b = await api('GET', '/bootstrap'); S.boot = b; await Promise.all([loadTickets(), loadEscs()]);
  if (S.sel && !S.tickets.some((t) => t.id === S.sel)) { S.sel = null; S.detail = null; }
  $('#envTag').hidden = !S.boot.env.mock; $('#sim').hidden = !(S.boot.env.mock && isWriter());
  renderAll(); if (S.view !== 'inbox') setView(S.view);
}
function showSecret(name, url, secret, key) {
  modal('Webhook details for ' + name, `<p style="margin:0 0 6px">Give these two values to the ${esc(name)} team. The app sends a webhook to the URL whenever a ticket changes, signed with the secret (HMAC SHA-256 in the <span class="mono">X-Signature</span> header).</p>
    <div class="field"><span>Webhook URL</span><div class="codebox">${esc(url)}</div></div><div class="field"><span>Webhook secret</span><div class="codebox">${esc(secret)}</div></div>
    <div class="envnote">Until the Nexus has a public address, apps cannot reach it. The Nexus still pulls changes every ${S.boot.env.syncSeconds} seconds.</div>
    ${key && isAdmin() ? `<button class="btn sm" id="regen">Generate a new secret</button>` : ''}`).addEventListener('click', async (ev) => {
    if (ev.target.id === 'regen') { const r = await attempt(() => api('PATCH', `/apps/${key}`, { regenerateSecret: true })); if (r) { ev.target.closest('.overlay').remove(); showSecret(name, url, r.webhookSecret, key); } }
  });
}
function openAddApp() {
  const o = modal('Add an application', `<p style="margin:0 0 10px;color:var(--muted)">Enter what the application's team gave you. The API key is stored encrypted on this server and is never shown again.</p>
    <div class="field"><label for="aName">Application name</label><input id="aName" placeholder="For example: InstantResumeAI" autocomplete="off"></div>
    <div class="field"><label for="aUrl">Support API address</label><input id="aUrl" placeholder="https://api.yourapp.com/support/v1" autocomplete="off"><span class="h">The base address that ends before /tickets.</span></div>
    <div class="field"><label for="aKey">API key</label><input id="aKey" type="password" autocomplete="new-password" placeholder="Paste the key"></div>
    <div class="field"><label for="aSec">Webhook secret (optional)</label><input id="aSec" type="password" autocomplete="new-password" placeholder="Leave empty and the Nexus creates one"></div>
    <div class="field"><label for="aP">Escalation contact: app admin email (optional)</label><input id="aP" type="email" placeholder="admin@yourapp.com"></div>
    <div class="field"><label for="aB">Backup admin email (optional)</label><input id="aB" type="email"></div>`, 'Save and test', async (ov) => {
    const g = (id) => ov.querySelector('#' + id).value;
    const r = await attempt(() => api('POST', '/apps', { name: g('aName'), baseUrl: g('aUrl'), apiKey: g('aKey'), webhookSecret: g('aSec'), contactPrimary: g('aP'), contactBackup: g('aB') }));
    if (!r) return false;
    await afterAppChange();
    modal(r.reachable ? r.app.name + ' is connected' : r.app.name + ' was saved, but is not reachable yet',
      `<p style="margin:0 0 8px">${r.reachable ? 'The Nexus reached the application and is loading its tickets.' : 'Problem: ' + esc(r.error || 'no answer') + '. Check the address and key with Edit, then Test connection.'}</p>
       <div class="field"><span>Give the app team this webhook URL</span><div class="codebox">${esc(r.webhookUrl)}</div></div><div class="field"><span>and this webhook secret (shown only here and under "Webhook secret")</span><div class="codebox">${esc(r.webhookSecret)}</div></div>`);
  });
  o.querySelector('.dialog').style.maxHeight = '92vh';
}
function openEditApp(key) {
  const a = appBy(key);
  modal('Edit ' + a.name, `<div class="field"><label for="eName">Application name</label><input id="eName" value="${esc(a.name)}"></div>
    <div class="field"><label for="eUrl">Support API address</label><input id="eUrl" value="${esc(a.baseUrl)}"></div>
    <div class="field"><label for="eKey">Replace API key</label><input id="eKey" type="password" autocomplete="new-password" placeholder="Leave empty to keep the current key (${esc(a.keyHint)})"></div>
    <div class="chk"><input type="checkbox" id="eOn" ${a.enabled ? 'checked' : ''}><label for="eOn">Active (untick to pause syncing without deleting anything)</label></div>
    <div style="margin-top:14px"><button class="btn sm" id="eDel" style="color:var(--crit)">Remove this application…</button></div>`, 'Save changes', async (ov) => {
    const g = (id) => ov.querySelector('#' + id);
    const r = await attempt(() => api('PATCH', '/apps/' + key, { name: g('eName').value, baseUrl: g('eUrl').value, apiKey: g('eKey').value || undefined, enabled: g('eOn').checked }));
    if (!r) return false; await afterAppChange(); toast('Saved.');
  }).addEventListener('click', (ev) => {
    if (ev.target.id !== 'eDel') return;
    ev.target.closest('.overlay').remove();
    modal('Remove ' + a.name, `<p style="margin:0 0 8px">This removes the application and the copy of its tickets and users kept in the Nexus. Nothing is deleted in the application itself. Escalations and the audit log are kept.</p><div class="field"><label for="dConf">Type the application name to confirm</label><input id="dConf" autocomplete="off"></div>`, 'Remove application', async (ov) => {
      if (ov.querySelector('#dConf').value.trim() !== a.name) { toast('The name does not match.'); return false; }
      if (!await attempt(() => api('DELETE', '/apps/' + key))) return false; await afterAppChange(); toast(a.name + ' removed.');
    });
  });
}
function openInvite() {
  modal('Add someone', `<div class="field"><label for="iName">Name</label><input id="iName"></div><div class="field"><label for="iEmail">Work email</label><input id="iEmail" type="email"></div>
    <div class="field"><label for="iRole">Role</label><select id="iRole"><option value="agent">Agent</option><option value="viewer">Viewer</option><option value="admin">Admin</option></select></div>
    <div class="field"><span>Apps they can see</span>${S.boot.apps.filter((a) => a.enabled).map((a) => `<div class="chk"><input type="checkbox" id="ia-${a.key}" checked><label for="ia-${a.key}">${esc(a.name)}</label></div>`).join('')}</div>`, 'Create account', async (o) => {
    const all = S.boot.apps.filter((a) => a.enabled), sel = all.filter((a) => o.querySelector('#ia-' + a.key).checked).map((a) => a.key);
    const r = await attempt(() => api('POST', '/team', { name: o.querySelector('#iName').value, email: o.querySelector('#iEmail').value, role: o.querySelector('#iRole').value, apps: sel.length === all.length ? [] : sel }));
    if (!r) return false;
    modal('Account created', `<p style="margin:0 0 6px">Give this temporary password to the person. Nothing is emailed from the development build.</p><div class="codebox">${esc(r.tempPassword)}</div>`); setView('team');
  });
}

function openEdit(id) {
  const m = (S.team || []).find((x) => x.id === id); if (!m) return;
  const apps = S.boot.apps.filter((a) => a.enabled), has = (k) => m.apps === '*' || m.apps.includes(k);
  modal('Edit ' + m.name, `<div class="field"><label for="eName">Name</label><input id="eName" value="${esc(m.name)}" maxlength="60"></div>
    <div class="field"><label for="eRole">Role</label><select id="eRole">${['agent', 'viewer', 'admin'].map((r) => `<option value="${r}" ${m.role === r ? 'selected' : ''}>${r[0].toUpperCase() + r.slice(1)}</option>`).join('')}</select></div>
    <div class="field"><span>Apps they can see</span>${apps.map((a) => `<div class="chk"><input type="checkbox" id="ea-${a.key}" ${has(a.key) ? 'checked' : ''}><label for="ea-${a.key}">${esc(a.name)}</label></div>`).join('')}</div>`, 'Save changes', async (o) => {
    const sel = apps.filter((a) => o.querySelector('#ea-' + a.key).checked).map((a) => a.key);
    if (!sel.length) { toast('Pick at least one app.'); return false; }
    const r = await attempt(() => api('PATCH', '/team/' + id, { name: o.querySelector('#eName').value, role: o.querySelector('#eRole').value, apps: sel.length === apps.length ? [] : sel }));
    if (!r) return false; toast('Saved.'); setView('team');
  });
}

/* escalate dialog: the preview comes from the server, so it is exactly what the admin will get */
function openEscalate() {
  const d = S.detail; if (!d) return; const t = d.ticket, a = appBy(t.app), u = d.user || { name: t.userEmail };
  const c = S.boot.settings.contacts[t.app] || {}, B = S.boot, sev0 = B.sev.p2;
  const to = [['Primary admin', c.p], ['Backup admin', c.b]].filter((x) => x[1]).map((x) => `<option value="${esc(x[1])}">${x[0]}: ${esc(x[1])}</option>`).join('');
  const SLA_OPTS = [15, 30, 60, 120, 240, 480, 1440], TAT_OPTS = [120, 240, 480, 1440, 2880, 4320, 10080];
  const html = `<div class="escgrid"><div class="escform">
    <div class="hint" style="color:var(--muted);font-size:12px;margin-bottom:10px">${dotOf(t.app)} ${esc(a.name)} · ticket ${esc(t.id)} · ${esc(u.name)}</div>
    <div class="field"><label for="e-to">Send to</label>${to || isAdmin() ? `<select id="e-to">${to}</select>` : ''}${to ? '' : '<div class="envnote">No contact set for this app. An admin can add one in Settings.</div>'}</div>
    ${isAdmin() ? '<div class="field"><label for="e-to2">Or another address (admins only)</label><input id="e-to2" type="email" placeholder="admin@company.com"></div>' : ''}
    <div class="field"><label for="e-cc">Cc (optional, comma separated)</label><input id="e-cc"></div>
    <div class="two"><div class="field"><label for="e-sev">Priority</label><select id="e-sev">${Object.entries(B.sev).filter(([, v]) => !v.legacy).map(([k, v]) => `<option value="${k}" ${k === 'p2' ? 'selected' : ''}>${v.label}</option>`).join('')}</select></div>
      <div class="field"><label for="e-cat">Category</label><select id="e-cat">${B.cats.map((x) => `<option>${esc(x)}</option>`).join('')}</select></div>
      <div class="field"><label for="e-sla">SLA: admin must acknowledge within</label><select id="e-sla">${SLA_OPTS.map((m) => `<option value="${m}" ${m === sev0.sla ? 'selected' : ''}>${labelMin(m)}</option>`).join('')}</select></div>
      <div class="field"><label for="e-tat">TAT: issue must be resolved within</label><select id="e-tat">${TAT_OPTS.map((m) => `<option value="${m}" ${m === sev0.tat ? 'selected' : ''}>${labelMin(m)}</option>`).join('')}<option value="custom">Custom date and time</option></select></div></div>
    <div class="field" id="e-tatc-wrap" hidden><label for="e-tatc">Resolve by</label><input id="e-tatc" type="datetime-local" value="${toLocalInput(new Date(Date.now() + 864e5))}"></div>
    <div class="field"><label for="e-imp">Impact</label><select id="e-imp">${B.impacts.map((x) => `<option>${x}</option>`).join('')}</select></div>
    <div class="field"><span>Flags</span>${B.flags.map((f, i) => `<div class="chk"><input type="checkbox" id="e-f${i}" value="${esc(f)}" ${f === 'User is waiting now' && needsReply(t) ? 'checked' : ''}><label for="e-f${i}">${esc(f)}</label></div>`).join('')}</div>
    <div class="field"><label for="e-sum">Issue summary</label><textarea id="e-sum">${esc(t.subject)}</textarea></div>
    <div class="field"><label for="e-chk">What support already checked</label><textarea id="e-chk" placeholder="For example: payment confirmed, no second account found"></textarea></div>
    <div class="field"><label for="e-act">Action needed from the admin</label><textarea id="e-act" placeholder="For example: grant the course to this user and confirm here"></textarea></div>
    <div class="chk"><input type="checkbox" id="e-msg" checked><label for="e-msg">Include the user's latest message in the email</label></div>
    <div class="chk"><input type="checkbox" id="e-uem"><label for="e-uem">Include the user's email address (email is not a secure channel)</label></div></div>
    <div><div style="color:var(--muted);font-size:12px">Email preview. Built by the server, so this is exactly what the admin receives. It updates as you change the form.</div><div id="ePrev"></div><div id="eErr" class="lerr"></div></div></div>`;
  let seq = 0;
  const read = (o) => {
    const g = (id) => o.querySelector('#' + id), tat = g('e-tat').value;
    return { ticketId: t.id, to: (g('e-to2')?.value.trim()) || g('e-to')?.value || '', cc: g('e-cc').value.trim(), severity: g('e-sev').value, category: g('e-cat').value, impact: g('e-imp').value, sla: +g('e-sla').value,
      tat: tat === 'custom' ? 0 : +tat, tatCustom: tat === 'custom' && g('e-tatc').value ? new Date(g('e-tatc').value).toISOString() : null, flags: B.flags.filter((f, i) => g('e-f' + i).checked),
      summary: g('e-sum').value.trim(), checked: g('e-chk').value.trim(), action: g('e-act').value.trim(), includeMsg: g('e-msg').checked, includeEmail: g('e-uem').checked };
  };
  const o = modal('Escalate to app admin', html, 'Send escalation', async (ov) => {
    const f = read(ov), r = await attempt(() => api('POST', '/escalations', f)); if (!r) return false;
    toast(`${r.escalation.id} sent to ${r.escalation.to} (${r.mailStatus}).`); await Promise.all([loadTickets(), loadDetail(), loadEscs()]); renderAll();
  });
  o.querySelector('.dialog').classList.add('wide');
  const upd = async () => {
    o.querySelector('#e-tatc-wrap').hidden = o.querySelector('#e-tat').value !== 'custom';
    const me = ++seq, f = read(o); if (f.tatCustom === null && o.querySelector('#e-tat').value === 'custom') f.tat = 1440;
    try {
      const p = await api('POST', '/escalations/preview', f); if (me !== seq) return;
      o.querySelector('#ePrev').innerHTML = p.subject ? mailBox(p) : ''; o.querySelector('#eErr').textContent = p.errors?.length ? 'Still needed: ' + p.errors.join(' ') : '';
    } catch (e) { if (me === seq) o.querySelector('#eErr').textContent = e.message; }
  };
  let tm; const later = () => { clearTimeout(tm); tm = setTimeout(upd, 250); };
  o.addEventListener('input', later);
  o.addEventListener('change', (ev) => { if (ev.target.id === 'e-sev') { const s = B.sev[ev.target.value]; o.querySelector('#e-sla').value = s.sla; o.querySelector('#e-tat').value = s.tat; } later(); });
  upd();
}

/* ---------- live refresh ---------- */
async function refresh() {
  if (!S.me || document.hidden) return;
  try {
    await Promise.all([loadTickets(), loadEscs(), refreshApps()]);
    if (S.sel && !(document.activeElement && document.activeElement.id === 'draft' && $('#draft').value)) await loadDetail();
    if (S.view === 'inbox') { renderRail(); renderTabs(); renderList(); if (!document.activeElement || document.activeElement.id !== 'draft') { renderThread(); renderPanel(); } }
    renderNav();
  } catch { /* retried on the next tick */ }
}
setInterval(refresh, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

(async () => { try { await api('GET', '/me'); await start(); } catch { showLogin(); } })();
