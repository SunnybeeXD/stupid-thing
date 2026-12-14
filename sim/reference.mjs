// Fast offline reference: N hands with the app's exact rules and the same basic strategy,
// using the shared engine's rule functions and a fresh 6-deck shoe per hand (as the app does).
import { orderedShoe, handValue, isBlackjack, isBust, dealerPlay, settle } from '../shared/engine.js';
import { decide } from './strategy.mjs';

const N = Number(process.argv[2] || 1_000_000);
const base = orderedShoe();
const rand = (n) => Math.floor(Math.random() * n);

const tally = { WIN: 0, BLACKJACK: 0, PUSH: 0, LOSE: 0 };
const byUp = {};
let net = 0, sumSq = 0, doubles = 0, playerBust = 0, dealerPlayed = 0, dealerBust = 0;

for (let h = 0; h < N; h++) {
  const deck = base.slice();
  let top = 0;
  const draw = () => { const j = top + rand(deck.length - top); [deck[top], deck[j]] = [deck[j], deck[top]]; return deck[top++]; };
  const s = { player: [], dealer: [], doubled: false, deck: { shift: draw } };
  s.player.push(draw()); s.dealer.push(draw()); s.player.push(draw()); s.dealer.push(draw());
  // engine helpers expect state.deck.shift()
  let bet = 1000; // cents ($10), like the app; a 1-cent bet would round 3:2 down
  if (!isBlackjack(s.player) && !isBlackjack(s.dealer)) {
    for (;;) {
      const a = decide(s.player, s.dealer[0], s.player.length === 2);
      if (a === 'stand') break;
      s.player.push(draw());
      if (a === "double") { s.doubled = true; bet = 2000; break; }
      const t = handValue(s.player).total;
      if (t >= 21) break;
    }
    if (isBust(s.player)) playerBust++;
    else { dealerPlay(s); dealerPlayed++; if (isBust(s.dealer)) dealerBust++; }
  }
  if (s.doubled) doubles++;
  const { outcome, payout } = settle(s, bet);
  tally[outcome]++;
  const r = (payout - bet) / 1000; // in units of the initial bet
  net += r; sumSq += r * r;
  const u = ['K', 'Q', 'J', '10'].includes(s.dealer[0].r) ? '10' : s.dealer[0].r;
  byUp[u] ??= [0, 0]; byUp[u][0]++; byUp[u][1] += r;
}
const mean = net / N;
const sd = Math.sqrt(sumSq / N - mean * mean);
console.log(JSON.stringify({
  hands: N,
  p: Object.fromEntries(Object.entries(tally).map(([k, v]) => [k, v / N])),
  houseEdge: -mean, ci95: (1.96 * sd) / Math.sqrt(N), sdPerHand: sd,
  edgeByUpcard: Object.fromEntries(['2','3','4','5','6','7','8','9','10','A'].map((k) => [k, +(byUp[k][1] / byUp[k][0]).toFixed(4)])),
  doubleRate: doubles / N, playerBustRate: playerBust / N, dealerBustWhenPlayed: dealerBust / dealerPlayed,
}));
