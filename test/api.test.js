// Integration test: needs DATABASE_URL pointing at a migrated database.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { prisma } from '../src/db.js';
import { verifyHand } from '../shared/engine.js';

const app = await buildApp({ logger: false, rateLimitMax: 10_000 });
const username = `t_${Date.now().toString(36)}`;
let cookie = '';

const call = async (method, url, payload) => {
  const res = await app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
  const set = res.cookies.find((c) => c.name === 'sid');
  if (set) cookie = set.value ? `sid=${set.value}` : '';
  return { status: res.statusCode, body: res.json() };
};

const startHand = async (bet) => {
  const { body } = await call('GET', '/api/game/fairness');
  return call('POST', '/api/game/start', { bet, clientSeed: `seed-${Math.random()}`, serverSeedHash: body.serverSeedHash });
};

after(async () => {
  await prisma.user.deleteMany({ where: { username } });
  await app.close();
});

test('auth + wallet + game flow keeps the ledger consistent', async () => {
  assert.equal((await call('GET', '/api/auth/me')).status, 401);

  let r = await call('POST', '/api/auth/register', { username, password: 'short' });
  assert.equal(r.status, 400);

  r = await call('POST', '/api/auth/register', { username, password: 'correct horse' });
  assert.equal(r.status, 201);
  assert.equal(r.body.user.balance, 100_000);

  r = await call('POST', '/api/auth/register', { username, password: 'correct horse' });
  assert.equal(r.status, 409);

  await call('POST', '/api/auth/logout', {});
  assert.equal((await call('GET', '/api/auth/me')).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { username, password: 'wrong password' })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { username, password: 'correct horse' })).status, 200);

  r = await call('POST', '/api/wallet/deposit', { amount: 50_000 });
  assert.equal(r.body.balance, 150_000);
  r = await call('POST', '/api/wallet/withdraw', { amount: 999_999_99 });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/wallet/withdraw', { amount: 20_000 });
  assert.equal(r.body.balance, 130_000);

  // Bet more than balance
  assert.equal((await startHand(500_000)).status, 400);
  // A start that doesn't match the current commitment is refused
  r = await call('POST', '/api/game/start', { bet: 1_000, clientSeed: 'x', serverSeedHash: '0'.repeat(64) });
  assert.equal(r.status, 409);

  // Play 30 hands with a basic strategy-ish loop
  for (let i = 0; i < 30; i++) {
    const commitment = (await call('GET', '/api/game/fairness')).body.serverSeedHash;
    let g = (await call('POST', '/api/game/start', { bet: 1_000, clientSeed: `c${i}`, serverSeedHash: commitment })).body;
    assert.ok(g.id, JSON.stringify(g));
    assert.equal(g.fairness.serverSeedHash, commitment);
    // the server committed to a new seed for the next hand
    assert.notEqual((await call('GET', '/api/game/fairness')).body.serverSeedHash, commitment);
    if (g.status === 'ACTIVE') {
      // the hole card, shoe and server seed must never leak mid-hand
      assert.deepEqual(g.dealer[1], { hidden: true });
      assert.equal(g.deck, undefined);
      assert.equal(g.fairness.serverSeed, null);
      assert.equal((await call('GET', '/api/game/current')).body.game.fairness.serverSeed, null);
      // can't start a second hand
      assert.equal((await startHand(1_000)).status, 409);
    }
    while (g.status === 'ACTIVE') {
      const action = i % 5 === 0 && g.actions.includes('double') ? 'double' : g.playerValue.total < 17 ? 'hit' : 'stand';
      g = (await call('POST', `/api/game/${action}`)).body;
    }
    assert.ok(['BLACKJACK', 'WIN', 'PUSH', 'LOSE'].includes(g.outcome));
    assert.ok(g.fairness.serverSeed);
    const v = await verifyHand({ ...g, ...g.fairness });
    assert.ok(v.ok, `hand ${g.id} failed verification: ${JSON.stringify(v)}`);
  }

  // Every hand in the history verifies too
  const history = (await call('GET', '/api/game/history')).body.games;
  assert.equal(history.length, 20);
  for (const h of history) assert.ok((await verifyHand(h)).ok, `history hand ${h.id}`);
  assert.equal((await call('POST', '/api/game/hit')).status, 404);

  // Ledger: balance == sum of all transactions
  const w = (await call('GET', '/api/wallet?limit=100')).body;
  const user = await prisma.user.findUnique({ where: { username } });
  const sum = await prisma.transaction.aggregate({ where: { userId: user.id }, _sum: { amount: true } });
  assert.equal(sum._sum.amount, user.balance);
  assert.equal(w.balance, user.balance);
  assert.equal(w.transactions[0].balanceAfter, user.balance);
});

test('concurrent bets cannot overspend', async () => {
  const user = await prisma.user.findUnique({ where: { username } });
  await prisma.user.update({ where: { id: user.id }, data: { balance: 1_500 } });
  const results = await Promise.all(
    Array.from({ length: 5 }, () => startHand(1_000)),
  );
  const ok = results.filter((r) => r.status === 200);
  assert.equal(ok.length, 1, results.map((r) => r.status).join(','));
  const after = await prisma.user.findUnique({ where: { id: user.id } });
  assert.ok(after.balance >= 0);
});
