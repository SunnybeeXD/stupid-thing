import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import {
  seededShoe, handValue, isBlackjack, settle, dealerPlay, deal, drawTo, verifyHand, sha256Hex, orderedShoe,
} from '../shared/engine.js';

const c = (r, s = 'S') => ({ r, s });
const key = (card) => card.r + card.s;

test('seeded shoe is a full 6-deck shoe and is deterministic', async () => {
  const a = await seededShoe('server-seed', 'client-seed');
  const b = await seededShoe('server-seed', 'client-seed');
  const other = await seededShoe('server-seed', 'different-client-seed');
  assert.equal(a.length, 312);
  assert.deepEqual(a.map(key).sort(), orderedShoe().map(key).sort());
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, other);
});

test('shuffle has no obvious bias (first card ace ≈ 1/13)', async () => {
  let aces = 0;
  const n = 1300;
  for (let i = 0; i < n; i++) if ((await seededShoe(`s${i}`, 'c'))[0].r === 'A') aces++;
  assert.ok(aces > 60 && aces < 140, `aces on top: ${aces}`);
});

test('sha256Hex matches node:crypto', async () => {
  const seed = randomBytes(32).toString('hex');
  assert.equal(await sha256Hex(seed), createHash('sha256').update(seed).digest('hex'));
});

test('hand values handle soft aces', () => {
  assert.deepEqual(handValue([c('A'), c('6')]), { total: 17, soft: true });
  assert.deepEqual(handValue([c('A'), c('6'), c('K')]), { total: 17, soft: false });
  assert.deepEqual(handValue([c('A'), c('A'), c('9')]), { total: 21, soft: true });
  assert.equal(handValue([c('K'), c('Q'), c('2')]).total, 22);
});

test('blackjack detection', () => {
  assert.ok(isBlackjack([c('A'), c('K')]));
  assert.ok(!isBlackjack([c('7'), c('7'), c('7')]));
});

test('payouts', () => {
  const bet = 1000;
  assert.deepEqual(settle({ player: [c('A'), c('K')], dealer: [c('9'), c('9')] }, bet), { outcome: 'BLACKJACK', payout: 2500 });
  assert.deepEqual(settle({ player: [c('A'), c('K')], dealer: [c('A'), c('Q')] }, bet), { outcome: 'PUSH', payout: 1000 });
  assert.deepEqual(settle({ player: [c('10'), c('9')], dealer: [c('A'), c('Q')] }, bet), { outcome: 'LOSE', payout: 0 });
  assert.deepEqual(settle({ player: [c('10'), c('9')], dealer: [c('10'), c('8')] }, bet), { outcome: 'WIN', payout: 2000 });
  assert.deepEqual(settle({ player: [c('10'), c('8')], dealer: [c('10'), c('8')] }, bet), { outcome: 'PUSH', payout: 1000 });
  assert.deepEqual(settle({ player: [c('10'), c('8'), c('5')], dealer: [c('10'), c('5'), c('9')] }, bet), { outcome: 'LOSE', payout: 0 });
  assert.deepEqual(settle({ player: [c('10'), c('2')], dealer: [c('10'), c('5'), c('9')] }, bet), { outcome: 'WIN', payout: 2000 });
});

test('dealer stands on soft 17 and draws on 16', () => {
  const s1 = { dealer: [c('A'), c('6')], deck: [c('5')] };
  dealerPlay(s1);
  assert.equal(s1.dealer.length, 2);
  const s2 = { dealer: [c('10'), c('6')], deck: [c('5')] };
  dealerPlay(s2);
  assert.equal(handValue(s2.dealer).total, 21);
});

test('verifyHand accepts an honest hand and rejects tampering', async () => {
  const serverSeed = 'abc123';
  const serverSeedHash = await sha256Hex(serverSeed);
  const clientSeed = 'player-seed';
  // Play an honest hand: hit once, then stand.
  const s = deal(await seededShoe(serverSeed, clientSeed));
  drawTo(s, 'player');
  const natural = isBlackjack(s.player.slice(0, 2)) || isBlackjack(s.dealer);
  if (natural) s.player.pop();
  if (!natural && handValue(s.player).total <= 21) dealerPlay(s);
  const { outcome, payout } = settle(s, 1000);
  const hand = { serverSeed, serverSeedHash, clientSeed, player: s.player, dealer: s.dealer, doubled: false, bet: 1000, outcome, payout };

  assert.equal((await verifyHand(hand)).ok, true);

  const swapped = { ...hand, dealer: [...hand.dealer] };
  swapped.dealer[0] = { r: swapped.dealer[0].r === 'K' ? 'Q' : 'K', s: 'S' };
  assert.equal((await verifyHand(swapped)).dealerCardsMatch, false);

  assert.equal((await verifyHand({ ...hand, payout: hand.payout + 1 })).resultMatches, false);
  assert.equal((await verifyHand({ ...hand, serverSeed: 'other' })).hashMatches, false);
  assert.equal((await verifyHand({ ...hand, clientSeed: 'other' })).ok, false);
});
