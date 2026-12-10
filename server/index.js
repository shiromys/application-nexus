'use strict';
const path = require('path');
const express = require('express');
const env = require('./env');
const db = require('./db');
const { run, setSetting, get } = db;
const A = require('./auth');
const apps = require('./apps');
const { APPS } = apps;
const sync = require('./sync');
const esc = require('./escalation');
const { api, webhooks } = require('./routes');
const escpage = require('./escpage');

async function main() {
  console.log('\n  Application Nexus (local development build)\n');
  await db.init();
  await apps.init();
  if (APPS.some((a) => a.mock)) await require('./mock/appserver').start();

  if (await A.seedAgents()) console.log(env.PRODUCTION ? '  Created the first admin account.' : '  Created the starter team accounts.');
  if (APPS.some((a) => a.mock) && !(await get("SELECT 1 FROM settings WHERE key = 'contacts'"))) {
    const c = {}; for (const a of APPS) if (a.mock) c[a.key] = { p: `${a.key}-admin@example.test`, b: `${a.key}-backup@example.test` };
    await setSetting('contacts', c); // placeholder contacts; change them in Settings
  }

  const app = express();
  app.disable('x-powered-by');
  if (env.PRODUCTION) app.set('trust proxy', 1); // Railway sits in front; needed for the real visitor address
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY'
    });
    next();
  });
  app.get('/healthz', (req, res) => res.type('text').send('ok'));
  app.use(express.json({ limit: '200kb', verify: (req, res, buf) => { req.rawBody = buf; } }));
  app.use('/webhooks', webhooks);
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, api);
  app.use(escpage);
  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', maxAge: 0 }));
  app.use((req, res) => res.status(404).type('text').send('Not found'));
  app.use((err, req, res, next) => { console.warn('[error] ' + (err && err.message)); if (res.headersSent) return next(err); res.status(500).json({ error: 'Something went wrong on the server.' }); });

  await new Promise((ok, bad) => app.listen(env.PORT, env.HOST, ok).on('error', bad));

  console.log(`  Nexus           http://${env.HOST === '127.0.0.1' ? 'localhost' : env.HOST}:${env.PORT}`);
  console.log(`  Email           ${env.SMTP_URL ? 'real delivery through your SMTP server' : 'dev outbox only (nothing is sent; see the Outbox page)'}`);
  console.log(`  Connected apps  ${APPS.filter((a) => a.enabled && a.configured).length} of ${APPS.filter((a) => a.enabled).length}${APPS.some((a) => a.mock) ? ' (includes demo apps; add your real ones on the Apps page)' : ''}`);
  if (!env.PRODUCTION) console.log('\n  Sign in with one of these (password: ' + env.DEV_PASSWORD + ')\n    admin@nexus.local   agent@nexus.local   ravi@nexus.local   viewer@nexus.local\n');
  else console.log(`\n  Production mode. Sign in as ${env.ADMIN_EMAIL}\n`);

  const r = await sync.syncAll({ full: true }); console.log('  First sync:', JSON.stringify(r));
  setInterval(() => sync.syncAll().catch((e) => console.warn('[sync] ' + e.message)), env.SYNC_SECONDS * 1000).unref();
  setInterval(() => esc.reminderJob().catch((e) => console.warn('[reminders] ' + e.message)), 60000).unref();
  setInterval(() => run('DELETE FROM sessions WHERE expires_at < ?', Date.now()).catch(() => {}), 3600000).unref();
}
main().catch((e) => { console.error(e.code === 'EADDRINUSE' ? `\n  Port ${env.PORT} is already in use. Close the other copy, or set NEXUS_PORT in .env.\n` : e); process.exit(1); });
