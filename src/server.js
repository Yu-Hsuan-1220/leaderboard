import { createApp } from './app.js';
import { openStore } from './store.js';

const PORT = Number(process.env.PORT ?? 8080);
const DB_PATH = process.env.DB_PATH ?? './data/leaderboard.db';
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS ?? '*';

const store = openStore(DB_PATH);
const server = createApp(store, { allowedOrigins: ALLOWED_ORIGINS });

server.listen(PORT, () => {
  console.log(`leaderboard listening on :${PORT} (db: ${DB_PATH}, origins: ${ALLOWED_ORIGINS})`);
});

function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  server.close(() => {
    store.close();
    process.exit(0);
  });
  server.closeIdleConnections();
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
