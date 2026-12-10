'use strict';
// Reads .env (if present) without any extra package, then exposes typed settings.
const fs = require('fs');
const path = require('path');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

// Production = running on Railway (or NODE_ENV=production). It turns off the demo apps and the starter accounts.
const PRODUCTION = !!process.env.RAILWAY_ENVIRONMENT || process.env.NODE_ENV === 'production';
const PORT = Number(process.env.NEXUS_PORT) || Number(process.env.PORT) || 3000;
const railwayUrl = process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '';

module.exports = {
  PORT, PRODUCTION,
  HOST: process.env.NEXUS_HOST || (PRODUCTION ? '0.0.0.0' : '127.0.0.1'),            // localhost only unless you change it
  PUBLIC_URL: process.env.NEXUS_PUBLIC_URL || railwayUrl || `http://localhost:${PORT}`, // used in escalation email links
  MOCK: PRODUCTION ? false : process.env.NEXUS_MOCK_APPS !== '0',              // run pretend app APIs on a second port
  MOCK_PORT: Number(process.env.NEXUS_MOCK_PORT) || 4100,
  SYNC_SECONDS: Number(process.env.NEXUS_SYNC_SECONDS) || 60,
  SESSION_MINUTES: Number(process.env.NEXUS_SESSION_MINUTES) || 480,
  SMTP_URL: process.env.NEXUS_SMTP_URL || '',             // empty = emails are stored in the dev outbox only
  MAIL_FROM: process.env.NEXUS_MAIL_FROM || 'Application Nexus <nexus@localhost>',
  DATABASE_URL: process.env.DATABASE_URL || '',            // PostgreSQL address, set in .env
  DATABASE_SSL: process.env.DATABASE_SSL || '',           // set to 0 to turn SSL off for a non-local database
  DB_FILE: process.env.NEXUS_DB_FILE || path.join(__dirname, '..', 'data', 'nexus.db'),
  DEV_PASSWORD: process.env.NEXUS_DEV_PASSWORD || 'nexus-dev',
  ADMIN_EMAIL: (process.env.NEXUS_ADMIN_EMAIL || '').trim().toLowerCase(),   // first admin account (production)
  ADMIN_PASSWORD: process.env.NEXUS_ADMIN_PASSWORD || '',
  ADMIN_NAME: process.env.NEXUS_ADMIN_NAME || 'Admin'
};
