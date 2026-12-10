'use strict';
// One-time copy of your apps, API keys, settings, team and escalations from the old SQLite file into PostgreSQL.
// Run once:  node scripts/migrate-sqlite.js
// Tickets, messages and users are not copied: Nexus fetches them again from your apps on the first sync.
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const env = require('../server/env');
const db = require('../server/db');

const TABLES = [
  ['apps', 'key'], ['settings', 'key'], ['agents', 'id'], ['escalations', 'id'], ['audit', 'id'], ['outbox', 'id']
];
(async () => {
  if (!fs.existsSync(env.DB_FILE)) { console.log(`No old database found at ${env.DB_FILE}. Nothing to copy.`); process.exit(0); }
  await db.init();
  const old = new DatabaseSync(env.DB_FILE);
  for (const [t, pk] of TABLES) {
    let rows; try { rows = old.prepare(`SELECT * FROM ${t}`).all(); } catch { console.log(`${t}: not in the old file, skipped`); continue; }
    const have = (await db.all('SELECT column_name AS c FROM information_schema.columns WHERE table_name = ?', t)).map((r) => r.c);
    let n = 0;
    for (const r of rows) {
      const cols = Object.keys(r).filter((c) => have.includes(c));
      const sql = `INSERT INTO ${t} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT (${pk}) DO NOTHING`;
      n += (await db.run(sql, ...cols.map((c) => r[c]))).changes;
    }
    if (['agents', 'audit', 'outbox'].includes(t) && rows.length) await db.run(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), (SELECT MAX(id) FROM ${t}))`);
    console.log(`${t}: ${n} copied of ${rows.length}`);
  }
  await db.run("INSERT INTO settings (key, value) VALUES ('demo_seeded', 'true') ON CONFLICT (key) DO NOTHING");
  old.close(); await db.close();
  console.log('\nDone. Start Nexus as usual; your tickets will load on the first sync.');
})().catch((e) => { console.error(e.message); process.exit(1); });
