import { createHash, randomBytes } from 'node:crypto';
import { prisma } from './db.js';

export const SESSION_COOKIE = 'sid';
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 7);

export const hashToken = (token) => createHash('sha256').update(token).digest('hex');

export function cookieOptions() {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  };
}

/** Create a DB session and set the cookie. Only a hash of the token is stored. */
export async function startSession(reply, userId) {
  const token = randomBytes(32).toString('base64url');
  await prisma.session.create({
    data: {
      id: hashToken(token),
      userId,
      expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000),
    },
  });
  reply.setCookie(SESSION_COOKIE, token, cookieOptions());
}

/** preHandler: rejects with 401 unless a valid session cookie is present. Sets request.user. */
export async function requireAuth(request, reply) {
  const token = request.cookies[SESSION_COOKIE];
  if (!token) return reply.code(401).send({ error: 'Not logged in' });

  const session = await prisma.session.findUnique({
    where: { id: hashToken(token) },
    include: { user: true },
  });

  if (!session || session.expiresAt < new Date()) {
    if (session) await prisma.session.delete({ where: { id: session.id } }).catch(() => {});
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.code(401).send({ error: 'Session expired, please log in again' });
  }

  request.user = session.user;
  request.sessionId = session.id;
}
