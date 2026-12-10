'use strict';
// Staff sign-in: scrypt password hashes, random session tokens (only a hash is stored),
// three roles, and optional per-person app access.
const crypto = require('crypto');
const env = require('./env');
const { get, run, all } = require('./db');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [kind, saltHex, hashHex] = String(stored).split('$');
  if (kind !== 'scrypt') return false;
  const h = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
  const want = Buffer.from(hashHex, 'hex');
  return h.length === want.length && crypto.timingSafeEqual(h, want);
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

async function createSession(res, agentId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + env.SESSION_MINUTES * 60000;
  await run('INSERT INTO sessions (token_hash, agent_id, expires_at) VALUES (?,?,?)', sha(token), agentId, expires);
  res.setHeader('Set-Cookie', `nexus_sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${env.SESSION_MINUTES * 60}${env.PRODUCTION ? '; Secure' : ''}`);
}
async function clearSession(req, res) {
  const t = parseCookies(req).nexus_sid;
  if (t) await run('DELETE FROM sessions WHERE token_hash = ?', sha(t));
  res.setHeader('Set-Cookie', `nexus_sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${env.PRODUCTION ? '; Secure' : ''}`);
}

function shapeAgent(r) {
  return { id: r.id, email: r.email, name: r.name, role: r.role, apps: r.apps === '*' ? '*' : r.apps.split(',').filter(Boolean) };
}
async function loadAgent(req) {
  const t = parseCookies(req).nexus_sid;
  if (!t) return null;
  const s = await get('SELECT * FROM sessions WHERE token_hash = ?', sha(t));
  if (!s || s.expires_at < Date.now()) { if (s) await run('DELETE FROM sessions WHERE token_hash = ?', sha(t)); return null; }
  const a = await get('SELECT * FROM agents WHERE id = ? AND active = 1', s.agent_id);
  if (!a) return null;
  await run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', Date.now() + env.SESSION_MINUTES * 60000, sha(t)); // sliding
  return shapeAgent(a);
}

const required = async (req, res, next) => {
  const a = await loadAgent(req);
  if (!a) return res.status(401).json({ error: 'Please sign in.' });
  req.agent = a; next();
};
const canWrite = (req, res, next) => (req.agent.role === 'viewer' ? res.status(403).json({ error: 'Your role is read-only.' }) : next());
const adminOnly = (req, res, next) => (req.agent.role !== 'admin' ? res.status(403).json({ error: 'Only admins can do this.' }) : next());
const canSeeApp = (agent, app) => agent.apps === '*' || agent.apps.includes(app);
const scopeApps = (agent) => (agent.apps === '*' ? null : agent.apps);

// Slow down password guessing: 8 tries per 10 minutes per email+address.
const attempts = new Map();
function loginAllowed(key) {
  const now = Date.now();
  const list = (attempts.get(key) || []).filter((t) => now - t < 600000);
  attempts.set(key, list);
  return list.length < 8;
}
const loginFailed = (key) => attempts.set(key, [...(attempts.get(key) || []), Date.now()]);

async function seedAgents() {
  if ((await get('SELECT COUNT(*) AS n FROM agents')).n > 0) return false;
  const now = new Date().toISOString();
  if (env.PRODUCTION) {
    if (!env.ADMIN_EMAIL || env.ADMIN_PASSWORD.length < 12) { console.error('\n  Set NEXUS_ADMIN_EMAIL and NEXUS_ADMIN_PASSWORD (at least 12 characters) in the Railway variables to create the first admin, then redeploy.\n'); process.exit(1); }
    await run('INSERT INTO agents (email,name,role,apps,pass_hash,active,created_at) VALUES (?,?,?,?,?,1,?)', env.ADMIN_EMAIL, env.ADMIN_NAME, 'admin', '*', hashPassword(env.ADMIN_PASSWORD), now);
    return true;
  }
  const add = (email, name, role, apps) => run('INSERT INTO agents (email,name,role,apps,pass_hash,active,created_at) VALUES (?,?,?,?,?,1,?)',
    email, name, role, apps, hashPassword(env.DEV_PASSWORD), now);
  await add('admin@nexus.local', 'Asha M.', 'admin', '*');
  await add('agent@nexus.local', 'Support Agent', 'agent', '*');
  await add('ravi@nexus.local', 'Ravi K.', 'agent', 'rev,sla,blm');
  await add('viewer@nexus.local', 'Dev Observer', 'viewer', '*');
  return true;
}

module.exports = {
  hashPassword, checkPassword, createSession, clearSession, loadAgent, shapeAgent, required, canWrite, adminOnly,
  canSeeApp, scopeApps, loginAllowed, loginFailed, seedAgents, all
};
