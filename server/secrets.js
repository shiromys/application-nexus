'use strict';
// Encrypts API keys and webhook secrets before they are stored (AES-256-GCM).
// The master key comes from NEXUS_SECRET_KEY, or is created once in data/secret.key.
// Anyone who copies only the database file cannot read the keys without that master key.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const env = require('./env');

function masterKey() {
  if (env.PRODUCTION && !process.env.NEXUS_SECRET_KEY) { console.error('\n  NEXUS_SECRET_KEY is not set. On Railway the disk is wiped on every deploy, so the key for saved API keys must be a variable. Add a long random value and redeploy.\n'); process.exit(1); }
  if (process.env.NEXUS_SECRET_KEY) return crypto.createHash('sha256').update(process.env.NEXUS_SECRET_KEY).digest();
  const f = path.join(path.dirname(env.DB_FILE), 'secret.key');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex');
}
const KEY = masterKey();

function enc(plain) {
  if (!plain) return '';
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}
function dec(stored) {
  if (!stored) return '';
  try {
    const [, iv, tag, ct] = stored.split(':'), d = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
  } catch { return ''; }
}
module.exports = { enc, dec, randomSecret: () => crypto.randomBytes(24).toString('hex') };
