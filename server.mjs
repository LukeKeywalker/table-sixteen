#!/usr/bin/env node
// Table Sixteen server entry point.
// Run: node server.mjs   (loopback, default port 4173)
// Env: PORT, HOST, GAMES_DIR, PUBLIC_DIR

import path from 'node:path';
import { startServer } from './lib/server.mjs';

const port = Number.parseInt(process.env.PORT ?? '4173', 10);
const host = process.env.HOST ?? '127.0.0.1';
const root = import.meta.dirname;
const gamesDir = process.env.GAMES_DIR
  ? path.resolve(process.env.GAMES_DIR)
  : path.join(root, 'public', 'games');
const publicDir = process.env.PUBLIC_DIR ? path.resolve(process.env.PUBLIC_DIR) : path.join(root, 'public');

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`Invalid PORT: ${process.env.PORT}`);
  process.exit(1);
}

try {
  const app = await startServer({ port, host, gamesDir, publicDir });
  const { address, port: boundPort } = app.server.address();
  console.log(`Table Sixteen listening on http://${host}:${boundPort}`);
  console.log(`Serving static files from ${publicDir}`);
  console.log(`Games discovered: ${app.games.size ? [...app.games.keys()].join(', ') : '(none)'}`);

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      console.log(`Received ${signal}, shutting down.`);
      app.close().then(() => process.exit(0), () => process.exit(1));
    });
  }
} catch (err) {
  console.error(`Failed to start server: ${err && err.message ? err.message : err}`);
  process.exit(1);
}