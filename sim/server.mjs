// Test server for the simulation: same app, rate limit raised so bots can play fast.
import { buildApp } from '../src/app.js';
const app = await buildApp({ logger: false, rateLimitMax: 1_000_000_000 });
await app.listen({ port: 3300, host: '127.0.0.1' });
console.log('sim server on :3300');
