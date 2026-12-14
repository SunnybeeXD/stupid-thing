// Independent audit: rebuild everything from the DATABASE (the server's own record),
// then compare it with the result files and with what each Haiku reported.
import { readFileSync } from 'node:fs';
import { prisma } from '../src/db.js';
import { verifyHand } from '../shared/engine.js';

// What each agent said in its final report: [wins, blackjacks, pushes, losses, net $]
const reported = {
  p01: [197, 27, 38, 238, 85], p02: [199, 25, 35, 241, -85], p03: [188, 31, 37, 244, 45], p04: [196, 13, 35, 256, -225],
  p05: [178, 25, 37, 260, -345], p06: [203, 31, 44, 222, 335], p07: [197, 26, 50, 227, 270], p08: [167, 25, 47, 261, -505],
  p09: [218, 19, 48, 215, 465], p10: [182, 21, 55, 242, -255], p11: [192, 29, 48, 231, 175], p12: [201, 23, 45, 231, 265],
  p13: [189, 15, 52, 244, -265], p14: [176, 12, 44, 268, -770], p15: [191, 26, 41, 242, -40], p16: [191, 26, 37, 246, -50],
  p17: [195, 19, 40, 246, -185], p18: [195, 19, 35, 251, -255], p19: [208, 23, 42, 227, 325], p20: [199, 20, 35, 246, -130],
};

const users = await prisma.user.findMany({
  where: { username: { startsWith: 'sim_p' } },
  include: { games: { include: { transactions: true }, orderBy: { id: 'asc' } }, transactions: true },
  orderBy: { username: 'asc' },
});

const problems = [];
let totalGames = 0, verified = 0, ledgerOk = 0;
const rows = [];
let first = Infinity, last = 0;

for (const u of users) {
  const player = u.username.split('_')[1];
  const games = u.games;
  const finished = games.filter((g) => g.status === 'FINISHED');
  if (games.length !== finished.length) problems.push(`${player}: ${games.length - finished.length} unfinished hands`);
  totalGames += finished.length;

  // 1. Each hand's own ledger entries match its bet and payout
  for (const g of finished) {
    const bets = g.transactions.filter((t) => t.type === 'BET').reduce((a, t) => a + t.amount, 0);
    const pays = g.transactions.filter((t) => t.type === 'PAYOUT').reduce((a, t) => a + t.amount, 0);
    if (bets === -g.bet && pays === g.payout) ledgerOk++;
    else problems.push(`${player} hand ${g.id}: ledger mismatch`);
    // 2. Re-verify the hand from the DB's stored seeds and cards (not from the bot's file)
    const v = await verifyHand({ ...g, player: g.state.player, dealer: g.state.dealer, doubled: g.state.doubled });
    if (v.ok) verified++;
    else problems.push(`${player} hand ${g.id}: failed verification`);
    first = Math.min(first, g.createdAt.getTime());
    last = Math.max(last, g.updatedAt.getTime());
  }

  // 3. Account balance equals the sum of all of its transactions
  const sum = u.transactions.reduce((a, t) => a + t.amount, 0);
  if (sum !== u.balance) problems.push(`${player}: balance ${u.balance} != ledger ${sum}`);

  // 4. The result file lists exactly the DB's hands, with the same outcomes
  const file = readFileSync(new URL(`./results/${player}.jsonl`, import.meta.url), 'utf8').trim().split('\n').map(JSON.parse);
  const dbById = new Map(finished.map((g) => [g.id, g]));
  const fileMatches = file.length === finished.length &&
    file.every((h) => dbById.get(h.id)?.outcome === h.outcome && dbById.get(h.id)?.payout === h.payout);
  if (!fileMatches) problems.push(`${player}: result file does not match database`);

  // 5. The agent's report matches the database
  const c = (o) => finished.filter((g) => g.outcome === o).length;
  const net = finished.reduce((a, g) => a + g.payout - g.bet, 0) / 100;
  const db = [c('WIN'), c('BLACKJACK'), c('PUSH'), c('LOSE'), net];
  const reportMatches = JSON.stringify(db) === JSON.stringify(reported[player]);
  if (!reportMatches) problems.push(`${player}: report ${reported[player]} vs DB ${db}`);

  const span = (Math.max(...finished.map((g) => g.updatedAt)) - Math.min(...finished.map((g) => g.createdAt))) / 1000;
  rows.push(`${player}  hands=${finished.length}  file=${fileMatches ? 'match' : 'MISMATCH'}  report=${reportMatches ? 'match' : 'MISMATCH'}  played over ${span.toFixed(0)}s`);
}

const ids = users.flatMap((u) => u.games.map((g) => g.id));
console.log(rows.join('\n'));
console.log(JSON.stringify({
  simUsers: users.length,
  finishedHands: totalGames,
  distinctHandIds: new Set(ids).size,
  handsReverifiedFromDb: verified,
  handsWithCorrectLedger: ledgerOk,
  playWindow: `${new Date(first).toISOString()} → ${new Date(last).toISOString()} (${((last - first) / 60000).toFixed(1)} min)`,
  problems,
}, null, 1));
await prisma.$disconnect();
