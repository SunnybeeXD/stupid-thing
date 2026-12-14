// Plays N hands of blackjack against the running app over its HTTP API, using basic strategy,
// verifies every hand with the provably-fair checker, and writes one JSON line per hand.
// Usage: node sim/play.mjs --player <name> --hands <n> [--bet 1000] [--base http://127.0.0.1:3300]
import { writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { verifyHand, handValue } from '../shared/engine.js';
import { decide } from './strategy.mjs';

const { values } = parseArgs({
  options: {
    player: { type: 'string' },
    hands: { type: 'string', default: '500' },
    bet: { type: 'string', default: '1000' },
    base: { type: 'string', default: 'http://127.0.0.1:3300' },
  },
});
const player = values.player;
const HANDS = Number(values.hands);
const BET = Number(values.bet);
if (!player || !/^[A-Za-z0-9_]{1,12}$/.test(player)) throw new Error('--player must be 1-12 letters/digits/_');

let cookie = '';
async function api(path, body) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(values.base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(cookie && { cookie }), ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    if (res.status === 429 && attempt < 60) {
      // Rate limited (e.g. the 10-per-minute signup limit): wait as told, plus jitter, then retry.
      const wait = Number(res.headers.get('retry-after') || 5) * 1000 + Math.random() * 3000;
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if ((res.status >= 500 || res.status === 409) && attempt < 3) continue; // transient: retry
    throw new Error(`${path} -> ${res.status} ${data.error ?? ''}`);
  }
}

const username = `sim_${player}_${randomBytes(3).toString('hex')}`.slice(0, 20);
await api('/api/auth/register', { username, password: 'simulation-pass' });

const lines = [];
let deposits = 0;
let failedVerifications = 0;
const started = Date.now();

for (let i = 0; i < HANDS; i++) {
  const { balance } = await api('/api/wallet');
  if (balance < BET * 2) {
    await api('/api/wallet/deposit', { amount: 100_000 });
    deposits += 100_000;
  }
  const { serverSeedHash } = await api('/api/game/fairness');
  let g = await api('/api/game/start', { bet: BET, clientSeed: randomBytes(16).toString('hex'), serverSeedHash });
  const actions = [];
  while (g.status === 'ACTIVE') {
    const action = decide(g.player, g.dealer[0], g.actions.includes('double'));
    actions.push(action);
    g = await api(`/api/game/${action}`, {});
  }
  const v = await verifyHand({ ...g, ...g.fairness });
  if (!v.ok) failedVerifications++;
  lines.push(JSON.stringify({
    player, id: g.id, initialBet: BET, finalBet: g.bet, outcome: g.outcome, payout: g.payout,
    net: g.payout - g.bet, doubled: g.doubled, actions,
    playerCards: g.player, dealerCards: g.dealer,
    playerTotal: handValue(g.player).total, dealerTotal: handValue(g.dealer).total,
    verified: v.ok,
  }));
}

const out = new URL(`./results/${player}.jsonl`, import.meta.url);
writeFileSync(out, lines.join('\n') + '\n');
const hands = lines.map((l) => JSON.parse(l));
const count = (o) => hands.filter((h) => h.outcome === o).length;
console.log(JSON.stringify({
  player, username, hands: hands.length,
  wins: count('WIN'), blackjacks: count('BLACKJACK'), pushes: count('PUSH'), losses: count('LOSE'),
  netDollars: hands.reduce((a, h) => a + h.net, 0) / 100,
  failedVerifications, depositsDollars: deposits / 100,
  seconds: Math.round((Date.now() - started) / 1000),
  file: out.pathname,
}));
