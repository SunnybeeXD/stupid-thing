import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

// DATABASE_URL looks like postgresql://USER:PASSWORD@HOST:5432/DBNAME
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
export const prisma = new PrismaClient({ adapter });

export class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Lock the user's row for the rest of the transaction. Every money-changing
 * operation goes through this so concurrent requests (double-clicks, two tabs)
 * are serialised and the balance can never go negative or be double-spent.
 */
export async function lockUser(tx, userId) {
  const rows = await tx.$queryRaw`SELECT id, balance FROM "users" WHERE id = ${userId} FOR UPDATE`;
  if (!rows.length) throw new HttpError(404, 'User not found');
  return rows[0];
}

/** Change a balance and write the matching ledger entry. Must be called inside a transaction after lockUser. */
export async function applyBalanceChange(tx, { userId, amount, type, gameId = null }) {
  const user = await tx.user.update({
    where: { id: userId },
    data: { balance: { increment: amount } },
  });
  if (user.balance < 0) throw new HttpError(400, 'Insufficient balance');
  await tx.transaction.create({
    data: { userId, type, amount, balanceAfter: user.balance, gameId },
  });
  return user.balance;
}
