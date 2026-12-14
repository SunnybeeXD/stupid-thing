// Combine every results/*.jsonl file into one set of statistics.
import { readdirSync, readFileSync } from 'node:fs';
const dir = new URL('./results/', import.meta.url);
const hands = readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
  .flatMap((f) => readFileSync(new URL(f, dir), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
const N = hands.length;
const pct = (x) => x / N;
const count = (fn) => hands.filter(fn).length;
const nets = hands.map((h) => h.net / h.initialBet);
const mean = nets.reduce((a, b) => a + b, 0) / N;
const sd = Math.sqrt(nets.reduce((a, r) => a + (r - mean) ** 2, 0) / (N - 1));
const natural = (h) => h.playerCards.length === 2 && h.playerTotal === 21 || (h.dealerCards.length === 2 && h.dealerTotal === 21);
const dealerPlayed = hands.filter((h) => !natural(h) && h.playerTotal <= 21);
const upVal = (c) => (c.r === 'A' ? 'A' : ['K', 'Q', 'J', '10'].includes(c.r) ? '10' : c.r);
const byUp = {};
for (const h of hands) {
  const u = upVal(h.dealerCards[0]);
  byUp[u] ??= { n: 0, net: 0 };
  byUp[u].n++; byUp[u].net += h.net / h.initialBet;
}
const dist = {};
for (const h of dealerPlayed) { const k = h.dealerTotal > 21 ? 'bust' : String(h.dealerTotal); dist[k] = (dist[k] || 0) + 1; }
const doubled = hands.filter((h) => h.doubled);
console.log(JSON.stringify({
  hands: N,
  players: new Set(hands.map((h) => h.player)).size,
  verified: count((h) => h.verified),
  p: { WIN: pct(count((h) => h.outcome === 'WIN')), BLACKJACK: pct(count((h) => h.outcome === 'BLACKJACK')),
       PUSH: pct(count((h) => h.outcome === 'PUSH')), LOSE: pct(count((h) => h.outcome === 'LOSE')) },
  houseEdge: -mean, ci95: 1.96 * sd / Math.sqrt(N),
  totalWageredDollars: hands.reduce((a, h) => a + h.finalBet, 0) / 100,
  netDollars: hands.reduce((a, h) => a + h.net, 0) / 100,
  doubleRate: doubled.length / N,
  doubleWinRate: doubled.filter((h) => h.outcome === 'WIN').length / doubled.length,
  playerBustRate: pct(count((h) => h.playerTotal > 21)),
  dealerBustWhenPlayed: (dist.bust || 0) / dealerPlayed.length,
  dealerFinal: Object.fromEntries(Object.entries(dist).map(([k, v]) => [k, v / dealerPlayed.length])),
  edgeByUpcard: Object.fromEntries(Object.entries(byUp).map(([k, v]) => [k, { n: v.n, playerReturn: v.net / v.n }])),
}, null, 1));
