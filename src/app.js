import 'dotenv/config';
// The Fastify app itself. It doesn't listen on a port; src/server.js does that.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { prisma } from './db.js';
import authRoutes from './routes/auth.js';
import walletRoutes from './routes/wallet.js';
import gameRoutes from './routes/game.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function buildApp(opts = {}) {
  const app = Fastify({ logger: opts.logger ?? true, trustProxy: true });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      },
    },
  });
  await app.register(cookie);
  await app.register(rateLimit, { max: opts.rateLimitMax ?? 300, timeWindow: '1 minute' });

  app.setErrorHandler((err, request, reply) => {
    if (err.validation) return reply.code(400).send({ error: err.message });
    const status = err.statusCode ?? 500;
    if (status >= 500) request.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? 'Something went wrong' : err.message });
  });

  app.get('/api/health', async () => ({ ok: true }));
  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(walletRoutes, { prefix: '/api/wallet' });
  await app.register(gameRoutes, { prefix: '/api/game' });

  await app.register(fastifyStatic, { root: path.join(__dirname, '..', 'public') });
  // The game engine, so the browser can verify hands with the same code the server deals with
  await app.register(fastifyStatic, {
    root: path.join(__dirname, '..', 'shared'),
    prefix: '/shared/',
    decorateReply: false,
  });

  // Clean up expired sessions once an hour
  const sweep = setInterval(() => {
    prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } }).catch(() => {});
  }, 3_600_000);
  sweep.unref();

  app.addHook('onClose', async () => {
    clearInterval(sweep);
    await prisma.$disconnect();
  });

  return app;
}
