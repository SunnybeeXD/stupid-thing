// Blackjack engine shared by the server (which deals) and the browser (which verifies).
// It only uses Web Crypto (globalThis.crypto.subtle), which exists in Node 20+ and in
// browsers on HTTPS or localhost, so both sides run exactly the same code.
//
// PROVABLY FAIR SCHEME
//   1. Before a hand, the server picks a random secret `serverSeed` and shows the player
//      only serverSeedHash = SHA-256(serverSeed). It cannot change the seed afterwards.
//   2. The player supplies a `clientSeed` (a fresh random one is generated per hand).
//   3. The shoe (6 decks, in a fixed starting order) is shuffled with Fisher–Yates, using
//      random numbers taken from HMAC-SHA256(key = serverSeed, message = `${clientSeed}:${round}`),
//      round = 0, 1, 2, ... Each HMAC gives eight 32-bit big-endian numbers; numbers at or
//      above the largest multiple of n below 2^32 are skipped, so every pick is unbiased.
//   4. Cards are dealt from the top: player, dealer, player, dealer, then the player's extra
//      cards, then the dealer's.
//   5. After the hand, the server reveals serverSeed so anyone can redo steps 1–4.

const SUITS = ['S', 'H', 'D', 'C'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const DECKS = 6;

const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

/** The unshuffled shoe: deck by deck, suit by suit (S, H, D, C), ranks A..K. */
export function orderedShoe(decks = DECKS) {
  const shoe = [];
  for (let d = 0; d < decks; d++) for (const s of SUITS) for (const r of RANKS) shoe.push({ r, s });
  return shoe;
}

/** Deterministically shuffle the shoe from the two seeds (see scheme above). */
export async function seededShoe(serverSeed, clientSeed, decks = DECKS) {
  const key = await crypto.subtle.importKey('raw', enc.encode(serverSeed), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  let round = 0;
  let pool = [];

  async function nextUint32() {
    if (pool.length === 0) {
      const sig = new DataView(await crypto.subtle.sign('HMAC', key, enc.encode(`${clientSeed}:${round++}`)));
      for (let i = 0; i < 32; i += 4) pool.push(sig.getUint32(i));
    }
    return pool.shift();
  }

  async function randomBelow(n) {
    const limit = Math.floor(2 ** 32 / n) * n;
    let x;
    do x = await nextUint32();
    while (x >= limit);
    return x % n;
  }

  const shoe = orderedShoe(decks);
  for (let i = shoe.length - 1; i > 0; i--) {
    const j = await randomBelow(i + 1);
    [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
  }
  return shoe;
}

// ---------- rules ----------

function cardPoints(card) {
  if (card.r === 'A') return 11;
  if (card.r === 'K' || card.r === 'Q' || card.r === 'J') return 10;
  return Number(card.r);
}

/** Returns { total, soft } — soft means an ace is still being counted as 11. */
export function handValue(cards) {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    total += cardPoints(c);
    if (c.r === 'A') aces++;
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return { total, soft: aces > 0 };
}

export const isBlackjack = (cards) => cards.length === 2 && handValue(cards).total === 21;
export const isBust = (cards) => handValue(cards).total > 21;

/** Deal from the top of an already-shuffled shoe: player, dealer, player, dealer. */
export function deal(shoe) {
  const deck = [...shoe];
  const player = [];
  const dealer = [];
  for (let i = 0; i < 2; i++) {
    player.push(deck.shift());
    dealer.push(deck.shift());
  }
  return { deck, player, dealer, doubled: false };
}

export function drawTo(state, who) {
  state[who].push(state.deck.shift());
  return state;
}

/** Dealer draws to 17 and stands on all 17s (including soft 17). */
export function dealerPlay(state) {
  while (handValue(state.dealer).total < 17) drawTo(state, 'dealer');
  return state;
}

/**
 * Decide the outcome of a finished hand.
 * `payout` is the total returned to the player, stake included:
 *   blackjack 3:2 -> bet * 2.5, win 1:1 -> bet * 2, push -> bet, lose -> 0
 */
export function settle(state, bet) {
  const p = handValue(state.player).total;
  const d = handValue(state.dealer).total;
  const pBJ = isBlackjack(state.player) && !state.doubled;
  const dBJ = isBlackjack(state.dealer);

  let outcome;
  if (pBJ && dBJ) outcome = 'PUSH';
  else if (pBJ) outcome = 'BLACKJACK';
  else if (dBJ) outcome = 'LOSE';
  else if (p > 21) outcome = 'LOSE';
  else if (d > 21) outcome = 'WIN';
  else if (p > d) outcome = 'WIN';
  else if (p === d) outcome = 'PUSH';
  else outcome = 'LOSE';

  const payout = { BLACKJACK: bet + Math.floor((bet * 3) / 2), WIN: bet * 2, PUSH: bet, LOSE: 0 }[outcome];
  return { outcome, payout };
}

// ---------- verification ----------

const sameCards = (a, b) => a.length === b.length && a.every((c, i) => c.r === b[i].r && c.s === b[i].s);

/**
 * Re-run a finished hand from its revealed seeds and compare it with what the server reported.
 * The only choices the player made are how many cards they took and whether they doubled;
 * everything else (every card, the dealer's draws, the result, the payout) must follow.
 * `bet` is the final stake (already doubled if the player doubled).
 */
export async function verifyHand({ serverSeed, serverSeedHash, clientSeed, player, dealer, doubled, bet, outcome, payout }) {
  const hashMatches = (await sha256Hex(serverSeed)) === serverSeedHash;

  const state = deal(await seededShoe(serverSeed, clientSeed));
  while (state.player.length < player.length) drawTo(state, 'player');
  state.doubled = Boolean(doubled);
  const natural = isBlackjack(state.player) || isBlackjack(state.dealer);
  if (!natural && !isBust(state.player)) dealerPlay(state);

  const expected = settle(state, bet);
  return {
    hashMatches,
    playerCardsMatch: sameCards(state.player, player),
    dealerCardsMatch: sameCards(state.dealer, dealer),
    resultMatches: expected.outcome === outcome && expected.payout === payout,
    expected: { player: state.player, dealer: state.dealer, ...expected },
    get ok() {
      return this.hashMatches && this.playerCardsMatch && this.dealerCardsMatch && this.resultMatches;
    },
  };
}
