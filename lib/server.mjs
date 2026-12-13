// HTTP layer for Table Sixteen: JSON API + safe static file serving.
//
// - Binds to loopback by default; PORT env is handled by server.mjs.
// - All API errors are JSON {error: "..."} with proper 4xx/5xx status.
// - Request bodies are capped (32 KiB) and must be valid JSON.
// - Static serving is jailed to the public directory; traversal, NUL bytes
//   and dotfiles are rejected.

import http from 'node:http';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { discoverGames, listGames } from './games.mjs';
import { Table, TableError } from './table.mjs';

const MAX_BODY_BYTES = 32 * 1024;
const MAX_NAME_LENGTH = 64;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function bearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

function readJsonBody(req, res) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return; // keep draining but discard beyond the cap
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        settled = true;
        reject(new HttpError(413, 'request body too large'));
        sendJson(res, 413, { error: 'request body too large' });
        res.once('finish', () => req.socket.destroy());
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim() === '') {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new HttpError(400, 'request body must be a JSON object'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'invalid JSON body'));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(new HttpError(400, `unreadable body: ${err.message}`));
      }
    });
  });
}

function cleanName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (name === '' || name.length > MAX_NAME_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

async function serveStatic(req, res, publicDir, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    throw new HttpError(405, 'method not allowed');
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, 'bad request path');
  }
  if (decoded.includes('\0')) throw new HttpError(400, 'bad request path');
  const rel = decoded === '/' ? '/index.html' : decoded;
  const target = path.resolve(publicDir, '.' + rel);
  if (target !== publicDir && !target.startsWith(publicDir + path.sep)) {
    throw new HttpError(403, 'forbidden');
  }
  const base = path.basename(target);
  if (base.startsWith('.')) throw new HttpError(404, 'not found');
  let info;
  try {
    info = await stat(target);
  } catch {
    throw new HttpError(404, 'not found');
  }
  if (!info.isFile()) throw new HttpError(404, 'not found');
  const { readFile } = await import('node:fs/promises');
  const data = await readFile(target);
  res.writeHead(200, {
    'Content-Type': CONTENT_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

/**
 * Start the Table Sixteen server.
 *
 * @param {object} opts
 * @param {number} [opts.port]       0 picks an ephemeral port
 * @param {string} [opts.host]       defaults to 127.0.0.1 (loopback)
 * @param {string} [opts.gamesDir]   defaults to <repo>/public/games
 * @param {string} [opts.publicDir]  defaults to <repo>/public
 * @param {object} [opts.log]        {warn, error, log} style logger
 * @param {number} [opts.botDelayMs]
 */
export async function startServer(opts = {}) {
  const {
    port = 4173,
    host = '127.0.0.1',
    gamesDir = path.join(import.meta.dirname, '..', 'public', 'games'),
    publicDir = path.resolve(path.join(import.meta.dirname, '..', 'public')),
    log = console,
    botDelayMs = 350,
  } = opts;

  const games = await discoverGames(gamesDir, log);
  const tables = new Map();

  function getTable(id) {
    const table = tables.get(id);
    if (!table) throw new HttpError(404, 'table not found');
    return table;
  }

  async function handleApi(req, res, pathname) {
    const method = req.method;

    // GET /api/games
    if (pathname === '/api/games') {
      if (method !== 'GET') throw new HttpError(405, 'method not allowed');
      sendJson(res, 200, listGames(games));
      return;
    }

    // /api/tables collection
    if (pathname === '/api/tables') {
      if (method === 'GET') {
        sendJson(res, 200, [...tables.values()].map((t) => t.listPublic()));
        return;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req, res);
        const game = games.get(body.game);
        if (!game) throw new HttpError(400, `unknown game: ${String(body.game)}`);
        const name = cleanName(body.name);
        if (!name) throw new HttpError(400, `name must be a non-empty string up to ${MAX_NAME_LENGTH} characters`);
        let max = game.max;
        if (body.max !== undefined && body.max !== null) {
          if (!Number.isInteger(body.max) || body.max < game.min || body.max > game.max) {
            throw new HttpError(400, `max must be an integer between ${game.min} and ${game.max}`);
          }
          max = body.max;
        }
        const table = new Table({
          id: randomUUID(),
          game: game.mod,
          max,
          botDelayMs,
          log,
        });
        const { token } = table.addPlayer(name);
        tables.set(table.id, table);
        // Acceptance contract (qa/): successful create/join return 200.
        sendJson(res, 200, { id: table.id, token });
        return;
      }
      throw new HttpError(405, 'method not allowed');
    }

    // /api/tables/:id[...]
    const match = /^\/api\/tables\/([^/]+)(?:\/(join|bot|start|move|rematch))?$/.exec(pathname);
    if (!match) throw new HttpError(404, 'not found');
    const [, id, action] = match;
    const table = getTable(id);
    const token = bearerToken(req);

    if (!action) {
      if (method !== 'GET') throw new HttpError(405, 'method not allowed');
      // Acceptance contract (qa/): the detail snapshot requires seat
      // credentials. Missing or unknown tokens are rejected, not degraded
      // to a spectator view.
      if (!token || table.seatForToken(token) === -1) {
        throw new HttpError(401, 'valid seat token required');
      }
      sendJson(res, 200, table.snapshot(token));
      return;
    }

    if (method !== 'POST') throw new HttpError(405, 'method not allowed');

    switch (action) {
      case 'join': {
        const body = await readJsonBody(req, res);
        const name = cleanName(body.name);
        if (!name) throw new HttpError(400, 'name must be a non-empty string');
        const { token: seatToken } = table.addPlayer(name);
        sendJson(res, 200, { id: table.id, token: seatToken });
        return;
      }
      case 'bot': {
        const body = await readJsonBody(req, res);
        let seat = body.seat;
        if (seat !== undefined && seat !== null && !Number.isInteger(seat)) {
          throw new HttpError(400, 'seat must be an integer');
        }
        sendJson(res, 200, table.addBot(token, seat));
        return;
      }
      case 'start': {
        await readJsonBody(req, res); // accept (and size-limit) the {} body
        sendJson(res, 200, table.start(token));
        return;
      }
      case 'move': {
        const body = await readJsonBody(req, res);
        if (!('move' in body)) throw new HttpError(400, 'move is required');
        sendJson(res, 200, table.move(token, body.version, body.move));
        return;
      }
      case 'rematch': {
        await readJsonBody(req, res);
        sendJson(res, 200, table.rematch(token));
        return;
      }
      default:
        throw new HttpError(404, 'not found');
    }
  }

  const server = http.createServer(async (req, res) => {
    let pathname;
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      pathname = url.pathname;
      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, pathname);
      } else {
        await serveStatic(req, res, publicDir, pathname);
      }
    } catch (err) {
      const status = err instanceof HttpError || err instanceof TableError ? err.status : 500;
      if (status >= 500) log.error(`[http] ${req.method} ${req.url}: ${err.stack || err}`);
      if (!res.headersSent) {
        try {
          sendJson(res, status, { error: status >= 500 ? 'internal error' : err.message });
        } catch {
          res.destroy();
        }
      } else {
        // Response was already sent (or is flushing); leave it alone.
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  return {
    server,
    games,
    tables,
    origin: `http://${host}:${server.address().port}`,
    async close() {
      for (const table of tables.values()) table.dispose();
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}