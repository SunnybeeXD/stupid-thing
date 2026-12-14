// Startup file for Plesk / Phusion Passenger.
// Passenger loads the startup file with require(), which can't load ES modules,
// so this CommonJS wrapper imports the real entry point, src/server.js, which starts the app.
import('./src/server.js').catch((err) => {
  console.error(err);
  process.exit(1);
});
