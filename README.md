# Blackjack — Fastify + Prisma + PostgreSQL

A single-player blackjack web app with user accounts and a play-money wallet.

- **Accounts**: register / log in / log out / change password. Passwords hashed with bcrypt (cost 12). Sessions are random 256-bit tokens in an `httpOnly`, `SameSite=Strict` cookie; only a SHA-256 hash of the token is stored in the database. Login and registration are rate-limited.
- **Money management**: every balance change (signup bonus, deposit, withdrawal, bet, payout) is written to a `transactions` ledger with the resulting balance. The wallet panel shows balance, totals and recent activity. Money is stored as integer **cents**.
- **Game**: 6-deck shoe shuffled with `crypto.randomInt`, dealer stands on all 17s, blackjack pays 3:2, double down on the first two cards, dealer peeks for blackjack. All game logic runs on the server; the client never sees the shoe or the dealer's hole card until the hand ends.
- **Provably fair**: before each hand the server commits to a secret seed by showing its SHA-256 hash; the player's browser adds its own random seed; the shoe is shuffled from both; and the server seed is revealed when the hand ends. A **Verify** button (on the table and in the hand history) rebuilds the deck in the browser and checks every card, the dealer's draws and the payout. The engine in `shared/engine.js` is the same file the server deals with and the browser verifies with, and it explains the exact algorithm.
- **Safety**: every money-changing request locks the user's row (`SELECT … FOR UPDATE`) inside a transaction, so double-clicks or parallel requests can't double-spend, and there can only be one hand in progress per user. A database `CHECK` constraint also guarantees balances never go negative.

> This is a play-money game. Handling real money would need licensing, KYC, a payment provider and much more.

## Quick start

Requires Node.js 22+ and PostgreSQL (or Docker).

```bash
# 1. Start Postgres (or point DATABASE_URL at your own, e.g. Neon, Supabase or Render)
docker compose up -d

# 2. Configure
cp .env.example .env

# 3. Install (also runs `prisma generate`) and create the tables
npm install
npm run db:deploy

# 4. Run
npm run dev          # or: npm start
```

Open http://localhost:3000, create an account, and you'll start with $1,000.

Run the tests (the API test needs the database from step 3):

```bash
npm test
```

## Limits (change in code)

| Setting | Value | File |
|---|---|---|
| Signup bonus | $1,000 | `src/routes/auth.js` |
| Min / max bet | $1 / $5,000 | `src/routes/game.js` |
| Max single deposit | $10,000 | `src/routes/wallet.js` |
| Max balance | $1,000,000 | `src/routes/wallet.js` |
| Session length | 7 days (`SESSION_DAYS`) | `.env` |

## API

All amounts are integer cents. All routes except register/login need the session cookie.

| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/api/auth/register` | `{ username, password }` | 3–20 chars `[A-Za-z0-9_]`, password 8–72 chars |
| POST | `/api/auth/login` | `{ username, password }` | |
| POST | `/api/auth/logout` | | |
| GET | `/api/auth/me` | | current user + balance |
| POST | `/api/auth/change-password` | `{ currentPassword, newPassword }` | logs out other devices |
| GET | `/api/wallet?limit=25` | | balance, summary, recent transactions |
| POST | `/api/wallet/deposit` | `{ amount }` | |
| POST | `/api/wallet/withdraw` | `{ amount }` | |
| GET | `/api/game/current` | | the hand in progress, or `null` |
| GET | `/api/game/fairness` | | `{ serverSeedHash }`: the commitment for your next hand |
| GET | `/api/game/history` | | last 20 finished hands, with revealed seeds for verification |
| POST | `/api/game/start` | `{ bet, clientSeed, serverSeedHash }` | deals a new hand; `serverSeedHash` must match the current commitment (409 otherwise) |
| POST | `/api/game/hit` · `/stand` · `/double` | | act on the current hand |

## Project layout

```
prisma/schema.prisma          data model (users, sessions, transactions, games)
prisma/migrations/            SQL migrations (run `npm run db:deploy` after updating)
prisma.config.mjs             Prisma 7 config (reads DATABASE_URL)
src/app.js                    Fastify app: security headers, cookies, rate limits, static files
src/server.js                 entry point: builds the app and starts listening
src/db.js                     Prisma client (pg adapter), row locking, ledger helper
src/auth.js                   session creation + requireAuth hook
src/routes/                   auth, wallet, game endpoints
shared/engine.js              game engine + provably fair shuffle, used by server AND browser
public/                       frontend (vanilla HTML/CSS/JS)
test/                         node:test unit + API tests
```

## Deploying to Render

1. Push this project to GitHub and create a **Web Service** on Render from the repo.
2. Settings:
   - **Root Directory**: empty if `package.json` is at the top of the repo
   - **Build Command**: `npm install --include=dev` (Prisma's CLI is a dev dependency)
   - **Start Command**: `npm run db:deploy && npm start` (applies any new migrations, then starts)
3. **Environment variables**: `DATABASE_URL` (your Postgres URL), `NODE_ENV=production`, `NODE_VERSION=22`.

For the database, use Render Postgres (free ones expire after 30 days) or a free Neon / Supabase database.
With Neon, use the direct connection string (the host without `-pooler`) so migrations run reliably.

## Deploying to Plesk

Plesk needs a PostgreSQL server added under Tools & Settings → Database Servers (many hosts only offer MariaDB).
Set the **Application Startup File** to `app.cjs`, the **Document Root** to `public`, add `DATABASE_URL` and
`NODE_ENV=production`, click **NPM install**, then **Run script** → `run db:deploy`.

## Production notes

- Set `NODE_ENV=production` and serve over HTTPS so the session cookie is marked `Secure`.
- Use `npm run db:deploy` (not `db:migrate`) on servers.
- After changing `schema.prisma`, run `npm run db:migrate -- --name your_change` locally to create a new migration.
- Ideas for next steps: splitting pairs, insurance, a persistent shoe with penetration, deposit/loss limits per day, an admin view.
