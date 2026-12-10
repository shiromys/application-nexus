# Application Nexus (local development build)

One console where a support person reads tickets from all your apps, replies to users, and escalates serious issues to the right app admin by email.

This build runs **only on your computer**. It starts with *pretend apps* that behave exactly like the real apps will, so you can see everything working before any app team has finished its API.

## What you need

- **Node.js 22.13 or newer** (https://nodejs.org, choose the LTS or Current installer). Check with `node -v`.
- Nothing else. No database server, no build tools.

## Run it

```
cd application-nexus
npm install
npm start
```

Open **http://localhost:3000** and sign in.

| Email | Role | Sees |
|---|---|---|
| admin@nexus.local | Admin | everything, plus Team, Outbox, Settings |
| agent@nexus.local | Agent | all apps, can reply and escalate |
| ravi@nexus.local | Agent | only Revalidate.ai, StarLegalAI, Benzaiten LMS |
| viewer@nexus.local | Viewer | read only |

Password for all four: `nexus-dev` (change it under Settings). Stop the server with `Ctrl + C`.

## Things to try

1. Open a ticket, write a reply, press **Send reply**. It goes to the pretend app through the same API a real app will use.
2. Press **Simulate new ticket** (top right). A pretend app creates a ticket and sends a signed webhook; it appears in the inbox within a second.
3. Open a ticket, press **Escalate to app admin**, fill the form. The preview is the exact email. Send it, then open **Outbox** (admin) to read it.
4. In the Outbox email, copy the private link and open it in another browser window. That is the page the app admin sees. Press Acknowledge or Mark resolved and watch the Nexus update.
5. Create an escalation with a short SLA and wait. The Nexus emails an automatic reminder when the time passes.

## Add your real applications (no files to edit)

Sign in as an admin, open **Apps**, press **Add application**, and enter:

1. the application's name,
2. its **Support API address** (the base address, for example `https://api.yourapp.com/support/v1`),
3. the **API key** its team issued.

The Nexus saves the key encrypted, tests the connection straight away, loads the app's tickets, and shows you a **webhook URL and secret** to give that app's team. Use **Edit or replace key** to rotate a key, pause an app, or remove it. Add a new application the same way whenever you build one.

When your real apps are in, press **Remove demo apps** on the same page.

Each real app must follow the Support API in the integration spec. While the Nexus is only on localhost, real apps cannot send webhooks to it, but the sync every 60 seconds still brings tickets in.

## Send real emails

Set `NEXUS_SMTP_URL` in `.env` (for example `smtps://user:password@smtp.gmail.com:465` with an app password). Without it, nothing leaves your computer.

## Start fresh

`npm run reset` deletes the local database, the saved application keys and the demo tickets. Then `npm start` again.

## Check that it works

With the server running, in a second terminal: `npm test`.

## Where things live

- `server/` the Nexus backend (`adapter.js` is the only code that talks to an app)
- `server/mock/appserver.js` the pretend apps
- `public/` the browser app
- `config/apps.json` only the demo applications offered on first start
- `data/` the local database and the encryption key for saved API keys (created on first start; keep it private and never commit it)

## Not built yet (on purpose)

Admin actions inside the apps (such as granting a course) are not done through the Nexus. Support opens the app's own admin panel from the user's link. Two-step sign-in, a real domain with HTTPS, a production database, backups and hosting are decided later with the managers.
