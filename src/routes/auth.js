import bcrypt from 'bcryptjs';
import { prisma, HttpError } from '../db.js';
import { SESSION_COOKIE, requireAuth, startSession } from '../auth.js';

const SIGNUP_BONUS = 100_000; // $1,000.00 in cents
const BCRYPT_ROUNDS = 12;
// Used so a login for an unknown username takes as long as a real one (no user enumeration by timing)
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

const credentialsSchema = {
  body: {
    type: 'object',
    required: ['username', 'password'],
    additionalProperties: false,
    properties: {
      username: { type: 'string', pattern: '^[A-Za-z0-9_]{3,20}$' },
      password: { type: 'string', minLength: 8, maxLength: 72 },
    },
  },
};

const publicUser = (u) => ({ id: u.id, username: u.username, balance: u.balance });

export default async function authRoutes(app) {
  const authRateLimit = { rateLimit: { max: 10, timeWindow: '1 minute' } };

  app.post('/register', { schema: credentialsSchema, config: authRateLimit }, async (request, reply) => {
    const username = request.body.username.toLowerCase();
    const passwordHash = await bcrypt.hash(request.body.password, BCRYPT_ROUNDS);

    let user;
    try {
      user = await prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: { username, passwordHash, balance: SIGNUP_BONUS },
        });
        await tx.transaction.create({
          data: { userId: created.id, type: 'SIGNUP_BONUS', amount: SIGNUP_BONUS, balanceAfter: SIGNUP_BONUS },
        });
        return created;
      });
    } catch (err) {
      if (err.code === 'P2002') throw new HttpError(409, 'That username is taken');
      throw err;
    }

    await startSession(reply, user.id);
    return reply.code(201).send({ user: publicUser(user) });
  });

  app.post('/login', { schema: credentialsSchema, config: authRateLimit }, async (request, reply) => {
    const username = request.body.username.toLowerCase();
    const user = await prisma.user.findUnique({ where: { username } });
    const ok = await bcrypt.compare(request.body.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) throw new HttpError(401, 'Invalid username or password');

    await startSession(reply, user.id);
    return { user: publicUser(user) };
  });

  app.post('/logout', { preHandler: requireAuth }, async (request, reply) => {
    await prisma.session.delete({ where: { id: request.sessionId } }).catch(() => {});
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/me', { preHandler: requireAuth }, async (request) => ({ user: publicUser(request.user) }));

  app.post(
    '/change-password',
    {
      preHandler: requireAuth,
      config: authRateLimit,
      schema: {
        body: {
          type: 'object',
          required: ['currentPassword', 'newPassword'],
          additionalProperties: false,
          properties: {
            currentPassword: { type: 'string', maxLength: 72 },
            newPassword: { type: 'string', minLength: 8, maxLength: 72 },
          },
        },
      },
    },
    async (request) => {
      const ok = await bcrypt.compare(request.body.currentPassword, request.user.passwordHash);
      if (!ok) throw new HttpError(401, 'Current password is incorrect');
      const passwordHash = await bcrypt.hash(request.body.newPassword, BCRYPT_ROUNDS);
      await prisma.$transaction([
        prisma.user.update({ where: { id: request.user.id }, data: { passwordHash } }),
        // log out every other device
        prisma.session.deleteMany({ where: { userId: request.user.id, NOT: { id: request.sessionId } } }),
      ]);
      return { ok: true };
    },
  );
}
