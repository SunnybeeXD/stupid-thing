import { createHash, randomBytes } from 'node:crypto';
import { prisma, HttpError, lockUser, applyBalanceChange } from '../db.js';
import { requireAuth } from '../auth.js';
import { seededShoe, deal, drawTo, dealerPlay, settle, handValue, isBlackjack, isBust } from '../../shared/engine.js';

export const MIN_BET = 100; // $1
export const MAX_BET = 500_000; // $5,000

/** A fresh secret seed for a future hand, plus the hash the player is shown in advance. */
function newServerSeed() {
  const seed = randomBytes(32).toString('hex');
  return { nextServerSeed: seed, nextServerSeedHash: createHash('sha256').update(seed).digest('hex') };
}

/** Make sure the user has a committed seed for their next hand and return its hash. */
async function currentCommitment(userId) {
  await prisma.user.updateMany({ where: { id: userId, nextServerSeedHash: null }, data: newServerSeed() });
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { nextServerSeedHash: true } });
  return user.nextServerSeedHash;
}

/** What the client is allowed to see: no shoe, no server seed, and no hole card until the hand ends. */
function view(game, balance) {
  const { player, dealer, doubled } = game.state;
  const finished = game.status === 'FINISHED';
  return {
    id: game.id,
    status: game.status,
    bet: game.bet,
    player,
    playerValue: handValue(player),
    dealer: finished ? dealer : [dealer[0], { hidden: true }],
    dealerValue: handValue(finished ? dealer : [dealer[0]]),
    doubled: Boolean(doubled),
    outcome: game.outcome,
    payout: game.payout,
    actions: finished
      ? []
      : ['hit', 'stand', ...(player.length === 2 && !doubled && balance >= game.bet ? ['double'] : [])],
    fairness: {
      serverSeedHash: game.serverSeedHash,
      clientSeed: game.clientSeed,
      serverSeed: finished ? game.serverSeed : null,
    },
    balance,
  };
}

/** Settle the hand, pay out, and mark the game finished. */
async function finish(tx, game, state) {
  const { outcome, payout } = settle(state, game.bet);
  const updated = await tx.game.update({
    where: { id: game.id },
    data: { state, status: 'FINISHED', outcome, payout },
  });
  let balance = (await tx.user.findUnique({ where: { id: game.userId }, select: { balance: true } })).balance;
  if (payout > 0) {
    balance = await applyBalanceChange(tx, { userId: game.userId, amount: payout, type: 'PAYOUT', gameId: game.id });
  }
  return view(updated, balance);
}

/** Run an action on the user's active game inside a locked transaction. */
function withActiveGame(userId, fn) {
  return prisma.$transaction(async (tx) => {
    const user = await lockUser(tx, userId);
    const game = await tx.game.findFirst({ where: { userId, status: 'ACTIVE' } });
    if (!game) throw new HttpError(404, 'No hand in progress');
    return fn(tx, game, structuredClone(game.state), user.balance);
  });
}

export default async function gameRoutes(app) {
  app.addHook('preHandler', requireAuth);

  app.get('/current', async (request) => {
    const game = await prisma.game.findFirst({
      where: { userId: request.user.id, status: 'ACTIVE' },
    });
    const { balance } = await prisma.user.findUnique({ where: { id: request.user.id }, select: { balance: true } });
    return { game: game ? view(game, balance) : null };
  });

  /** The hash of the server seed that will be used for the user's next hand. */
  app.get('/fairness', async (request) => ({ serverSeedHash: await currentCommitment(request.user.id) }));

  /** Finished hands with everything needed to verify them. */
  app.get('/history', async (request) => {
    const games = await prisma.game.findMany({
      where: { userId: request.user.id, status: 'FINISHED' },
      orderBy: { id: 'desc' },
      take: 20,
      select: {
        id: true, bet: true, outcome: true, payout: true, createdAt: true, state: true,
        serverSeed: true, serverSeedHash: true, clientSeed: true,
      },
    });
    return {
      games: games.map(({ state, ...g }) => ({
        ...g,
        player: state.player,
        dealer: state.dealer,
        doubled: Boolean(state.doubled),
      })),
    };
  });

  app.post(
    '/start',
    {
      schema: {
        body: {
          type: 'object',
          required: ['bet', 'clientSeed', 'serverSeedHash'],
          additionalProperties: false,
          properties: {
            bet: { type: 'integer', minimum: MIN_BET, maximum: MAX_BET },
            clientSeed: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[\\x21-\\x7E]+$' },
            serverSeedHash: { type: 'string', pattern: '^[0-9a-f]{64}$' },
          },
        },
      },
    },
    async (request) => {
      const { bet, clientSeed, serverSeedHash } = request.body;
      const userId = request.user.id;

      return prisma.$transaction(async (tx) => {
        const locked = await lockUser(tx, userId);
        const active = await tx.game.findFirst({ where: { userId, status: 'ACTIVE' }, select: { id: true } });
        if (active) throw new HttpError(409, 'Finish your current hand first');
        if (locked.balance < bet) throw new HttpError(400, 'Insufficient balance');

        // The player must have seen the commitment we're about to use.
        const user = await tx.user.findUnique({ where: { id: userId }, select: { nextServerSeed: true, nextServerSeedHash: true } });
        if (!user.nextServerSeed || user.nextServerSeedHash !== serverSeedHash) {
          throw new HttpError(409, 'The fairness seed has changed. Please try again.');
        }

        const state = deal(await seededShoe(user.nextServerSeed, clientSeed));
        const game = await tx.game.create({
          data: {
            userId, bet, state, clientSeed,
            serverSeed: user.nextServerSeed,
            serverSeedHash: user.nextServerSeedHash,
          },
        });
        // Commit to a brand-new seed for the following hand.
        await tx.user.update({ where: { id: userId }, data: newServerSeed() });
        const balance = await applyBalanceChange(tx, { userId, amount: -bet, type: 'BET', gameId: game.id });

        // A natural blackjack on either side ends the hand immediately (dealer peeks).
        if (isBlackjack(state.player) || isBlackjack(state.dealer)) return finish(tx, game, state);
        return view(game, balance);
      });
    },
  );

  app.post('/hit', async (request) =>
    withActiveGame(request.user.id, async (tx, game, state, balance) => {
      drawTo(state, 'player');
      const total = handValue(state.player).total;
      if (total > 21) return finish(tx, game, state);
      if (total === 21) return finish(tx, game, dealerPlay(state)); // auto-stand on 21
      const updated = await tx.game.update({ where: { id: game.id }, data: { state } });
      return view(updated, balance);
    }),
  );

  app.post('/stand', async (request) =>
    withActiveGame(request.user.id, async (tx, game, state) => finish(tx, game, dealerPlay(state))),
  );

  app.post('/double', async (request) =>
    withActiveGame(request.user.id, async (tx, game, state, balance) => {
      if (state.player.length !== 2 || state.doubled) throw new HttpError(400, 'You can only double on your first two cards');
      if (balance < game.bet) throw new HttpError(400, 'Insufficient balance to double');

      await applyBalanceChange(tx, { userId: game.userId, amount: -game.bet, type: 'BET', gameId: game.id });
      state.doubled = true;
      drawTo(state, 'player');
      if (!isBust(state.player)) dealerPlay(state);
      const doubledGame = await tx.game.update({ where: { id: game.id }, data: { bet: game.bet * 2, state } });
      return finish(tx, doubledGame, state);
    }),
  );
}
