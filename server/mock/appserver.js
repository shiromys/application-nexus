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
const NO_BILLING = ['ios'], NO_SECTIONS = [];
const STATUS = { rev: { state: 'degraded', message: 'Bulk validation jobs are running slowly. We are working on it.' }, blm: { state: 'outage', message: 'SSO sign-in is failing for some organisations.' },
  ira: { state: 'operational', message: '' }, rba: { state: 'operational', message: '' }, sla: { state: 'operational', message: '' }, chw: { state: 'operational', message: '' }, ach: { state: 'operational', message: '' } }; // ios has no /status on purpose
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


// ---- sample data for billing, activity and sections (Phase B, spec v4 sections 3, 4 and 9) ----
const PRICE = { Pro: '29.00', Growth: '49.00', Starter: '15.00', Business: '99.00', Firm: '149.00', Team: '79.00', Annual: '120.00', Monthly: '12.00', 'Org plan': '250.00' };
const planStatus = (u) => (u.plan === 'Free' ? 'none' : u.account_status === 'trial' ? 'trialing' : u.id === 'u3' ? 'past_due' : 'active');
const ITEMS = { // what each user has paid for. LMS apps sell per course, so items name the course.
  u12: [['Annual plan', 'plan', 'active', '120.00', 'yearly', 75], ['Prompt Engineering Basics', 'course', 'active', '49.00', 'one_time', 60], ['AI for Operations', 'course', 'active', '79.00', 'one_time', 30]],
  u13: [['Monthly plan', 'plan', 'active', '12.00', 'monthly', 1]],
  u14: [['Org plan (250 seats)', 'plan', 'active', '250.00', 'monthly', 330], ['SSO add-on', 'addon', 'active', '40.00', 'monthly', 200]],
  u15: [['Org plan (100 seats)', 'plan', 'active', '250.00', 'monthly', 360]],
  u5: [['Business plan', 'plan', 'active', '99.00', 'monthly', 600], ['50,000 credits', 'credit_pack', 'active', '50.00', 'one_time', 4]]
};
const planName = (u) => (/plan$/i.test(u.plan) ? u.plan : `${u.plan} plan`);
const maskEmail = (e) => e.replace(/^(.).*?(@.*)$/, '$1***$2');
function billingFor(appKey, u) {
  const ps = planStatus(u), paid = ps !== 'none' && ps !== 'trialing';
  const price = PRICE[u.plan] || '0.00';
  const evs = billingEventsFor(u), lastPaid = evs.find((e) => e.status === 'paid' && /^payment/.test(e.type));
  return { user_id: u.id, plan: u.plan, plan_status: ps, billing_period: u.plan === 'Annual' ? 'yearly' : paid || ps === 'trialing' ? 'monthly' : 'none',
    next_renewal_at: paid ? ago(-20 * 1440) : ps === 'trialing' ? ago(-8 * 1440) : null, current_period_end: paid ? ago(-20 * 1440) : null,
    amount_due: ps === 'past_due' ? price : '0.00', currency: 'USD', payment_method_type: ps === 'none' ? 'none' : paid ? 'card' : 'none',
    last_payment_at: lastPaid ? lastPaid.occurred_at : null, total_paid: evs.filter((e) => e.status === 'paid' && /^payment/.test(e.type)).reduce((t, e) => t + Number(e.amount), 0).toFixed(2),
    items: (ITEMS[u.id] || (paid ? [[planName(u), 'plan', ps === 'past_due' ? 'past_due' : 'active', price, 'monthly', 200]] : [])).map(([name, type, status, p, period, d]) => ({ name, type, status, price: p, currency: 'USD', period, purchased_at: ago(d * 1440), expires_at: period === 'one_time' ? null : ago(-20 * 1440) })),
    billing_admin_url: `https://admin.${slug(demoName(appKey))}.example/billing/${u.id}` };
}
function billingEventsFor(u) {
  const price = PRICE[u.plan] || '0.00', ps = planStatus(u); if (ps === 'none' || ps === 'trialing') return [];
  const ev = [];
  const mk = (type, daysAgo, status, extra) => ev.push(Object.assign({ id: `${u.id}-b${ev.length}`, type, occurred_at: ago(daysAgo * 1440), amount: price, currency: 'USD', status, invoice_number: null, description: `${planName(u)}, ${u.plan === 'Annual' ? 'yearly' : 'monthly'}`,
    item_name: planName(u), item_type: 'plan', failure_reason: null, payment_method_type: 'card', receipt_status: 'not_applicable', receipt_sent_at: null, invoice_sent_at: null, sent_to: null, document_number: null }, extra || {}));
  const rec = (days, extra) => Object.assign({ receipt_status: 'sent', receipt_sent_at: ago(days * 1440 - 2), sent_to: maskEmail(u.email) }, extra || {});
  if (u.id === 'u3') { mk('payment_failed', 2, 'failed', { failure_reason: 'card_declined', invoice_number: 'INV-3041', invoice_sent_at: ago(2 * 1440 + 5), receipt_status: 'not_sent' }); mk('invoice_created', 2, 'open', { invoice_number: 'INV-3041', invoice_sent_at: ago(2 * 1440 + 5), sent_to: maskEmail(u.email) }); }
  if (u.id === 'u12') {
    mk('payment_succeeded', 75, 'paid', rec(75, { invoice_number: 'INV-4101', amount: '120.00', description: 'Annual plan', item_name: 'Annual plan', receipt_number: 'RCT-4101' }));
    mk('payment_succeeded', 60, 'paid', rec(60, { invoice_number: 'INV-4188', amount: '49.00', description: 'Course purchase', item_name: 'Prompt Engineering Basics', item_type: 'course' }));
    mk('payment_succeeded', 30, 'paid', rec(30, { invoice_number: 'INV-4290', amount: '79.00', description: 'Course purchase', item_name: 'AI for Operations', item_type: 'course', receipt_status: 'failed', receipt_sent_at: null }));
    mk('payment_failed', 31, 'failed', { invoice_number: 'INV-4289', amount: '79.00', description: 'Course purchase', item_name: 'AI for Operations', item_type: 'course', failure_reason: 'authentication_failed', receipt_status: 'not_sent' });
    mk('payment_succeeded', 12, 'paid', rec(12, { invoice_number: 'INV-4360', amount: '19.00', description: 'Certificate fee', item_name: 'Certificate: Prompt Engineering Basics', item_type: 'addon' }));
    mk('payment_succeeded', 8, 'paid', rec(8, { invoice_number: 'INV-4402', amount: '9.00', description: 'Course purchase', item_name: 'Data Literacy Starter', item_type: 'course' }));
  } else if (u.id === 'u13') {
    mk('payment_succeeded', 1, 'paid', rec(1, { invoice_number: 'INV-5520', document_number: 'RCT-5520' })); mk('invoice_created', 1, 'paid', { invoice_number: 'INV-5520', invoice_sent_at: ago(1 * 1440 - 1), sent_to: maskEmail(u.email) });
  } else if (u.id === 'u5') {
    mk('payment_succeeded', 4, 'paid', rec(4, { invoice_number: 'INV-6012', amount: '50.00', description: 'Credit pack', item_name: '50,000 credits', item_type: 'credit_pack' }));
    for (let m = 1; m <= 5; m++) mk('payment_succeeded', 20 + m * 30, 'paid', rec(20 + m * 30, { invoice_number: 'INV-59' + (10 + m) }));
  } else if (u.id !== 'u3') {
    for (let m = 0; m < 4; m++) mk('payment_succeeded', ps === 'past_due' ? 32 : 10 + m * 30, 'paid', rec(10 + m * 30, { invoice_number: `INV-2${u.id.slice(1).padStart(3, '0')}${m}`, receipt_status: m === 3 ? 'not_sent' : 'sent', receipt_sent_at: m === 3 ? null : ago((10 + m * 30) * 1440 - 2) }));
  }
  if (u.id === 'u3') mk('payment_succeeded', 32, 'paid', rec(32, { invoice_number: 'INV-2003' }));
  mk('plan_changed', 120, 'paid', { amount: '0.00', description: `Changed to ${u.plan}` });
  return ev.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
}
function activityFor(u) {
  const ev = []; const mk = (type, m, summary, area, outcome, device) => ev.push({ id: `${u.id}-a${ev.length}`, type, occurred_at: ago(m), summary, area: area || null, outcome: outcome || null, device: device || 'Chrome on Windows', country: 'US' });
  mk('sign_in', 12, 'Signed in', 'Account', 'success');
  if (u.id === 'u1') { mk('action', 95, 'Exported a resume as PDF', 'Export', 'success'); mk('error', 96, 'Export layout check failed on template v3', 'Export', 'failed'); mk('action', 140, 'Edited the skills section', 'Editor', 'success'); }
  if (u.id === 'u3') { mk('error', 60, 'Day 2 email in "Product Managers" was not sent', 'Campaigns', 'failed'); mk('payment', 2880, 'Payment declined by the card issuer', 'Billing', 'failed'); }
  if (u.id === 'u5') { mk('action', 200, 'Started a validation job of 48,000 rows', 'Bulk validation', 'success'); mk('error', 180, 'Job stopped updating at 62%', 'Bulk validation', 'failed'); }
  if (u.id === 'u14') { mk('sign_in_failed', 24, 'Sign-in failed after the SSO redirect', 'SSO', 'failed', 'Safari on macOS'); mk('sign_in_failed', 26, 'Sign-in failed after the SSO redirect', 'SSO', 'failed', 'Chrome on Windows'); }
  if (u.id === 'u12') { mk('action', 78, 'Completed course "Prompt Engineering Basics"', 'Courses', 'success'); mk('ticket', 75, 'Opened a support ticket', 'Support'); }
  mk('plan_change', 5000, `Plan set to ${u.plan}`, 'Billing', 'success'); mk('signup', Math.round((Date.now() - new Date(u.created_at)) / 60000), 'Created the account', 'Account', 'success');
  return ev.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
}
const SEC = {
  rba: (u) => [{ id: 'campaigns', title: 'Campaigns', layout: 'table', columns: [{ key: 'name', label: 'Campaign' }, { key: 'sent', label: 'Sent' }, { key: 'state', label: 'State' }], rows: u.id === 'u3' ? [{ name: 'Product Managers', sent: '140 of 280', state: 'Day 2 email failed', status: 'error' }, { name: 'Designers', sent: '90 of 90', state: 'Completed', status: 'ok' }] : [{ name: 'Test campaign', sent: '20 of 20', state: 'Completed', status: 'ok' }] }],
  sla: (u) => [{ id: 'docs', title: 'Documents analysed', layout: 'metrics', metrics: [{ label: 'This month', value: u.id === 'u7' ? '38' : '12' }, { label: 'Remaining on plan', value: u.id === 'u7' ? '62' : '18' }, { label: 'Failed checks', value: u.id === 'u7' ? '1' : '0' }] }],
  chw: () => [{ id: 'models', title: 'Models and imports', layout: 'table', columns: [{ key: 'name', label: 'Item' }, { key: 'when', label: 'When' }, { key: 'result', label: 'Result' }], rows: [{ name: 'Customer file import', when: '7 days ago', result: '60 accounts re-scored', status: 'warning' }, { name: 'Churn model v2', when: '30 days ago', result: 'Trained', status: 'ok' }] }],
  ios: () => [{ id: 'sessions', title: 'Interview sessions', layout: 'table', columns: [{ key: 'kind', label: 'Session' }, { key: 'length', label: 'Recorded' }, { key: 'score', label: 'Score' }], rows: [{ kind: 'Mock interview (Android)', length: '0 s', score: 'n/a', status: 'error' }, { kind: 'Behavioural practice', length: '14 min', score: '42 / 100', status: 'warning' }] }],
  ira: (u) => [{ id: 'usage', title: 'Resume usage', layout: 'summary', items: [{ label: 'Resumes created', value: u.plan === 'Free' ? '3' : '14' }, { label: 'Exports this month', value: u.id === 'u1' ? '6' : '1' }, { label: 'Default template', value: u.id === 'u1' ? 'Template v3' : 'Classic' }] }],
  rev: (u) => [{ id: 'credits', title: 'Usage and credits', layout: 'summary', items: [{ label: 'Credits left', value: u.id === 'u5' ? '2,140' : '300' }, { label: 'Rows validated this month', value: u.id === 'u5' ? '112,400' : '260' }, { label: 'API access', value: u.account_status === 'trial' ? 'Not included in trial' : 'Enabled' }] },
    { id: 'jobs', title: 'Recent jobs', layout: 'table', columns: [{ key: 'job', label: 'Job' }, { key: 'rows', label: 'Rows' }, { key: 'state', label: 'State' }], rows: u.id === 'u5' ? [{ job: 'Q4 customer list', rows: '48,000', state: 'Stuck at 62%', status: 'error' }, { job: 'Webinar leads', rows: '6,200', state: 'Completed', status: 'ok' }] : [{ job: 'Test list', rows: '120', state: 'Completed', status: 'ok' }] }],
  ach: (u) => [{ id: 'enrol', title: 'Access and enrollments', layout: 'table', columns: [{ key: 'course', label: 'Course' }, { key: 'access', label: 'Access' }, { key: 'started', label: 'Started' }], rows: [{ course: 'Prompt Engineering Basics', access: 'Full', started: '2026-11-02' }, { course: 'AI for Operations', access: u.id === 'u13' ? 'Subscription' : 'Full', started: '2026-11-20' }] },
    { id: 'progress', title: 'Progress', layout: 'table', columns: [{ key: 'course', label: 'Course' }, { key: 'pct', label: 'Complete' }, { key: 'cert', label: 'Certificate' }], rows: u.id === 'u12' ? [{ course: 'Prompt Engineering Basics', pct: '100%', cert: 'Not issued', status: 'warning' }, { course: 'AI for Operations', pct: '35%', cert: 'n/a' }] : [{ course: 'Prompt Engineering Basics', pct: '20%', cert: 'n/a' }] }],
  blm: (u) => [{ id: 'enrol', title: 'Organisation and learners', layout: 'metrics', metrics: [{ label: 'Learners', value: u.id === 'u14' ? '212' : '84' }, { label: 'Active this week', value: u.id === 'u14' ? '139' : '40' }, { label: 'SSO errors today', value: u.id === 'u14' ? '31' : '0' }] },
    { id: 'events', title: 'Recent platform events', layout: 'timeline', events: u.id === 'u14' ? [{ at: ago(25), title: 'SSO redirect errors started', detail: 'Error after redirect for 31 learners' }, { at: ago(2880), title: 'Bulk enrol of 40 learners', detail: 'Completed' }] : [{ at: ago(900), title: 'Bulk enrol rejected', detail: 'Row 14 had a trailing space' }] }]
};
const manifestFor = (k) => ({ app_name: demoName(k), user_label: { ach: 'student', blm: 'organisation', rev: 'account' }[k] || 'user', spec_version: '1', capabilities: { billing: !NO_BILLING.includes(k), activity: has(k, 'users.activity'), sections: !!SEC[k] && !NO_SECTIONS.includes(k), actions: has(k, 'users.actions') },
  sections: !NO_SECTIONS.includes(k) && SEC[k] ? SEC[k]({ id: 'x', account_status: 'active', plan: 'Pro' }).map((x) => ({ id: x.id, title: x.title, layout: x.layout })) : [], admin_url: `https://admin.${slug(demoName(k))}.example`, status_page_url: null });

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
  // Guests: pay by email without an account. One registered later: new id, old guest id listed in previous_ids.
  for (const a of Object.keys(st.apps)) for (const u of Object.values(st.apps[a].users)) u.account_type = u.account_type || 'registered';
  const mkU = (app, id, name, email, plan, extra) => { st.apps[app].users[id] = Object.assign({ id, name, email, plan, account_status: 'active', created_at: ago(3 * 1440), last_active_at: ago(90), admin_url: `https://admin.${slug(demoName(app))}.example/users/${id}` }, extra); };
  const mkT = (app, uid, subject, text, mins) => { const id = String(st.seq++), when = ago(mins); st.apps[app].tickets.push({ id, subject, status: 'open', priority: 'normal', channel: 'form', user_id: uid, user_email: (st.apps[app].users[uid] || { email: 'sam.guest@example.com' }).email, assignee: null, created_at: when, updated_at: when, messages: [{ id: `${id}-m0`, ticket_id: id, type: 'user', author: 'Sam Guest', body_text: text, attachments: [], created_at: when }] }); };
  mkU('ira', 'g-501', 'Priya Guest', 'priya.guest@example.com', 'Pro', { account_type: 'guest' });
  mkT('ira', 'g-501', 'Paid but cannot download my resume', 'I paid by email and have no account. How do I download?', 55);
  mkU('ira', 'u-901', 'Sam Guest', 'sam.guest@example.com', 'Pro', { account_type: 'registered', previous_ids: ['g-777'] });
  mkT('ira', 'u-901', 'Question about my invoice', 'Hi, can I get my invoice again?', 40);
  mkT('ira', 'g-777', 'Payment went through twice?', 'I checked out as a guest and see two charges.', 300); // written before they registered; the old id no longer exists
  const extra = Number(process.env.NEXUS_MOCK_EXTRA) || 0; // testing aid: many extra tickets, each from its own user
  for (let i = 0; i < extra; i++) {
    const id = `x${i}`, tid = String(st.seq++), when = ago(600 + i);
    st.apps.ira.users[id] = { id, name: `Test User ${i}`, email: `test${i}@example.test`, plan: 'Pro', account_status: 'active', created_at: ago(5000), last_active_at: when, admin_url: '' };
    st.apps.ira.tickets.push({ id: tid, subject: `Bulk test ticket ${i}`, status: 'open', priority: 'normal', channel: 'email', user_id: id, user_email: `test${i}@example.test`, assignee: null, created_at: when, updated_at: when,
      messages: [{ id: `${tid}-m0`, ticket_id: tid, type: 'user', author: `Test User ${i}`, body_text: 'Hello', attachments: [], created_at: when }] });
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
const publicTicket = (t, st) => ({ user_name: process.env.NEXUS_MOCK_USERNAME && st?.users?.[t.user_id] ? st.users[t.user_id].name : undefined,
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

  app.post('/mock/userfail/:on', (req, res) => { global.MOCK_USERFAIL = req.params.on === 'on'; res.json({ userfail: global.MOCK_USERFAIL }); }); // testing aid
  app.post('/mock/:app/users/:id/delete', async (req, res) => {
    const st = state.apps[req.params.app]; if (!st?.users[req.params.id]) return err(res, 404, 'not_found', 'Unknown user');
    delete st.users[req.params.id]; st.tickets = st.tickets.filter((t) => t.user_id !== req.params.id); save();
    const body = JSON.stringify({ event: 'user.deleted', app: req.params.app, user_id: req.params.id, at: new Date().toISOString() });
    const sig = crypto.createHmac('sha256', mockSecret(req.params.app)).update(body).digest('hex');
    await fetch(`http://127.0.0.1:${env.PORT}/webhooks/${req.params.app}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature': sig }, body }).catch(() => {});
    res.json({ ok: true });
  });

  // --- the Support API from the integration spec ---
  const r = express.Router({ mergeParams: true });
  r.use(async (req, res, next) => {
    if (Number(process.env.NEXUS_MOCK_DELAY)) await new Promise((ok) => setTimeout(ok, Number(process.env.NEXUS_MOCK_DELAY)));
    const k = req.params.app;
    if (!state.apps[k]) return err(res, 404, 'not_found', 'Unknown app');
    if (req.headers.authorization !== `Bearer ${mockKey(k)}`) return err(res, 401, 'unauthorized', 'Invalid API key');
    req.st = state.apps[k]; req.appKey = k; next();
  });
  const need = (cap) => (req, res, next) => (has(req.appKey, cap) ? next() : err(res, 404, 'not_found', 'This app does not offer that yet'));

  r.get('/health', async (req, res) => {
    if (SLOW[req.appKey]) await new Promise((ok) => setTimeout(ok, SLOW[req.appKey]));
    res.json({ status: 'ok', version: '1', app: demoName(req.appKey), capabilities: ALL_CAPS.filter((c) => has(req.appKey, c)).concat([].concat(NO_BILLING.includes(req.appKey) ? [] : ['billing'], has(req.appKey, 'users.activity') ? ['activity'] : [], SEC[req.appKey] && !NO_SECTIONS.includes(req.appKey) ? ['sections'] : [])) });
  });
  r.get('/tickets', need('tickets.list'), (req, res) => {
    let list = req.st.tickets.slice();
    const { status, assignee, updated_since, q } = req.query;
    if (status) list = list.filter((t) => t.status === status);
    if (assignee) list = list.filter((t) => t.assignee === assignee);
    if (updated_since && !process.env.NEXUS_MOCK_NOSINCE) list = list.filter((t) => t.updated_at > updated_since);
    if (q) list = list.filter((t) => (t.subject + ' ' + t.messages.map((m) => m.body_text).join(' ')).toLowerCase().includes(String(q).toLowerCase()));
    list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const start = parseInt(req.query.cursor, 10) || 0;
    const page = list.slice(start, start + limit);
    res.json({ items: page.map((t) => publicTicket(t, req.st)), next_cursor: start + limit < list.length ? String(start + limit) : null });
  });
  r.get('/tickets/:id', need('tickets.get'), (req, res) => {
    const t = req.st.tickets.find((x) => x.id === req.params.id);
    if (!t) return err(res, 404, 'not_found', 'Ticket not found');
    const shape = process.env.NEXUS_MOCK_MSGSHAPE; // test knob: sibling | endpoint | none
    if (shape === 'sibling') return res.json({ ticket: publicTicket(t), messages: t.messages });
    if (shape === 'endpoint' || shape === 'none') return res.json(publicTicket(t));
    return res.json(Object.assign(publicTicket(t), { messages: t.messages }));
  });
  r.get('/tickets/:id/messages', (req, res) => { const t = req.st.tickets.find((x) => x.id === req.params.id); if (!t) return err(res, 404, 'not_found', 'Ticket not found'); if (process.env.NEXUS_MOCK_MSGSHAPE === 'endpoint') return res.json({ items: t.messages }); err(res, 404, 'not_found', 'No such route'); });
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
  r.get('/users/:id', need('users.get'), (req, res) => (global.MOCK_USERFAIL && req.params.id !== 'u1' ? err(res, 403, 'forbidden', 'This API key may only read administrator accounts') : req.st.users[req.params.id] ? res.json(req.st.users[req.params.id]) : err(res, 404, 'not_found', 'User not found')));
  r.get('/users/:id/tickets', need('users.tickets'), (req, res) => res.json({ items: req.st.tickets.filter((t) => t.user_id === req.params.id).map(publicTicket), next_cursor: null }));
  r.post('/users/:id/actions', need('users.actions'), (req, res) => {
    const u = req.st.users[req.params.id]; if (!u) return err(res, 404, 'not_found', 'User not found');
    const a = req.body?.action;
    if (!['resend_verification', 'send_password_reset'].includes(a)) return err(res, 400, 'validation_failed', 'unknown action');
    console.log(`[mock ${req.appKey}] ${a} queued for ${u.email}`); res.status(202).json({ status: 'queued' });
  });
  const userOr404 = (req, res) => req.st.users[req.params.id] || (err(res, 404, 'not_found', 'User not found'), null);
  r.get('/users/:id/activity', need('users.activity'), (req, res) => { const u = userOr404(req, res); if (u) res.json({ items: activityFor(u), next_cursor: null }); });
  r.get('/users/:id/billing', (req, res) => { if (NO_BILLING.includes(req.appKey)) return err(res, 404, 'not_found', 'This app does not offer that yet'); const u = userOr404(req, res); if (u) res.json(billingFor(req.appKey, u)); });
  r.get('/users/:id/billing/events', (req, res) => { if (NO_BILLING.includes(req.appKey)) return err(res, 404, 'not_found', 'This app does not offer that yet'); const u = userOr404(req, res); if (u) res.json({ items: billingEventsFor(u), next_cursor: null }); });
  r.get('/users/:id/sections', (req, res) => { if (!SEC[req.appKey] || NO_SECTIONS.includes(req.appKey)) return err(res, 404, 'not_found', 'This app does not offer that yet'); const u = userOr404(req, res); if (u) res.json({ sections: SEC[req.appKey](u).map((x) => Object.assign({ admin_url: u.admin_url }, x)) }); });
  r.get('/manifest', (req, res) => res.json(manifestFor(req.appKey)));
  r.get('/status', (req, res) => (STATUS[req.appKey] ? res.json(Object.assign({ updated_at: ago(15) }, STATUS[req.appKey])) : err(res, 404, 'not_found', 'This app does not offer that yet')));
  app.use('/:app/support/v1', r);

  return new Promise((ok) => {
    const srv = app.listen(env.MOCK_PORT, '127.0.0.1', () => { console.log(`  Pretend apps    http://127.0.0.1:${env.MOCK_PORT}  (local stand-ins that follow the Support API spec)`); ok(srv); });
  });
}

module.exports = { start };
