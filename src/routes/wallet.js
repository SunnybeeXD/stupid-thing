import { prisma, HttpError, lockUser, applyBalanceChange } from '../db.js';
import { requireAuth } from '../auth.js';

export const MAX_BALANCE = 100_000_000; // $1,000,000.00
const MAX_DEPOSIT = 1_000_000; // $10,000.00 per deposit

const amountSchema = (max) => ({
  body: {
    type: 'object',
    required: ['amount'],
    additionalProperties: false,
    properties: { amount: { type: 'integer', minimum: 100, maximum: max } }, // cents
  },
});

export default async function walletRoutes(app) {
  app.addHook('preHandler', requireAuth);

  app.get('/', async (request) => {
    const limit = Math.min(Number(request.query.limit) || 25, 100);
    const [user, transactions, stats] = await Promise.all([
      prisma.user.findUnique({ where: { id: request.user.id }, select: { balance: true } }),
      prisma.transaction.findMany({
        where: { userId: request.user.id },
        orderBy: { id: 'desc' },
        take: limit,
        select: { id: true, type: true, amount: true, balanceAfter: true, gameId: true, createdAt: true },
      }),
      prisma.transaction.groupBy({
        by: ['type'],
        where: { userId: request.user.id },
        _sum: { amount: true },
      }),
    ]);
    const sum = (t) => stats.find((s) => s.type === t)?._sum.amount ?? 0;
    return {
      balance: user.balance,
      transactions,
      summary: {
        deposited: sum('DEPOSIT') + sum('SIGNUP_BONUS'),
        withdrawn: -sum('WITHDRAWAL'),
        wagered: -sum('BET'),
        won: sum('PAYOUT'),
        netGaming: sum('PAYOUT') + sum('BET'),
      },
    };
  });

  app.post('/deposit', { schema: amountSchema(MAX_DEPOSIT) }, async (request) => {
    const { amount } = request.body;
    const balance = await prisma.$transaction(async (tx) => {
      const user = await lockUser(tx, request.user.id);
      if (user.balance + amount > MAX_BALANCE) {
        throw new HttpError(400, 'Deposit would exceed the maximum balance of $1,000,000');
      }
      return applyBalanceChange(tx, { userId: user.id, amount, type: 'DEPOSIT' });
    });
    return { balance };
  });

  app.post('/withdraw', { schema: amountSchema(MAX_BALANCE) }, async (request) => {
    const { amount } = request.body;
    const balance = await prisma.$transaction(async (tx) => {
      const user = await lockUser(tx, request.user.id);
      if (user.balance < amount) throw new HttpError(400, 'Insufficient balance');
      return applyBalanceChange(tx, { userId: user.id, amount: -amount, type: 'WITHDRAWAL' });
    });
    return { balance };
  });
}
