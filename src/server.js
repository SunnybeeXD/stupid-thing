// Entry point: builds the app and starts listening.
// Works however it's started: `node src/server.js`, app.cjs, or a wrapper Plesk generates
// (no top-level await, so it can even be loaded with require() on Node 22+).
// Under Plesk / Phusion Passenger, Passenger takes over whatever port is passed to listen().
import { buildApp } from './app.js';

buildApp()
  .then((app) => app.listen({ port: Number(process.env.PORT || 3000), host: process.env.HOST || '0.0.0.0' }))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
