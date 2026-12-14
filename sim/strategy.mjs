// Basic strategy for 6 decks, dealer stands on soft 17, double on any first two cards,
// no splitting (the app doesn't offer it) and no surrender.
import { handValue } from '../shared/engine.js';

const up = (card) => (card.r === 'A' ? 11 : ['K', 'Q', 'J'].includes(card.r) ? 10 : Number(card.r));

/** Returns 'hit' | 'stand' | 'double'. */
export function decide(player, dealerUp, canDouble) {
  const { total, soft } = handValue(player);
  const d = up(dealerUp);
  const dbl = (fallback) => (canDouble ? 'double' : fallback);

  if (soft) {
    if (total >= 19) return 'stand';
    if (total === 18) {
      if (d >= 3 && d <= 6) return dbl('stand');
      if (d === 2 || d === 7 || d === 8) return 'stand';
      return 'hit';
    }
    if (total === 17) return d >= 3 && d <= 6 ? dbl('hit') : 'hit';
    if (total === 15 || total === 16) return d >= 4 && d <= 6 ? dbl('hit') : 'hit';
    if (total === 13 || total === 14) return d >= 5 && d <= 6 ? dbl('hit') : 'hit';
    return 'hit'; // soft 12 (A,A)
  }
  if (total >= 17) return 'stand';
  if (total >= 13) return d <= 6 ? 'stand' : 'hit';
  if (total === 12) return d >= 4 && d <= 6 ? 'stand' : 'hit';
  if (total === 11) return d <= 10 ? dbl('hit') : 'hit';
  if (total === 10) return d <= 9 ? dbl('hit') : 'hit';
  if (total === 9) return d >= 3 && d <= 6 ? dbl('hit') : 'hit';
  return 'hit';
}
