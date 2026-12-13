// QA fixture server: a minimal in-memory implementation of the Table Sixteen
// shared contract, used ONLY to self-test the QA acceptance suite when the
// real server.mjs is absent (pre-integration). Not part of the product.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');
const GAMES_DIR = path.join(PUBLIC_DIR, 'games');
const MAX_BODY = 64 * 1024;
const BOT_DELAY_MS = 40;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

// Auto-discover games by filename, mirroring the real server's contract.
const games = new Map();
for (const file of fs.readdirSync(GAMES_DIR).filter((f) => f.endsWith('.mjs')).sort()) {
  const mod = await import(pathToFileURL(path.join(GAMES_DIR, file)).href);
  if (!mod?.id || typeof mod.create !== 'function') throw new Error(`fixture game ${file} is malformed`);
  games.set(mod.id, mod);
}

const tables = new Map(); // id -> table
const byToken = new Map(); // token -> { tableId, seat }
const botTimers = new Map(); // tableId -> timer
let nextTableId = 1;

const newToken = () => crypto.randomBytes(24).toString('base64url');
const occupied = (t) => t.seats.filter(Boolean).length;

function snapshot(t, seat) {
  const g = games.get(t.game);
  const state = t.state;
  const known = Number.isInteger(seat);
  const active = known && state && t.phase === 'playing' && state.turn === seat;
  return {
    id: t.id,
    game: t.game,
    max: t.max,
    phase: t.phase,
    players: t.seats.map((s) => (s ? { name: s.name, bot: s.bot } : null)),
    you: known ? seat : null,
    host: t.hostSeat,
    version: t.version,
    view: state ? g.view(state, known ? seat : 0) : null,
    moves: active ? g.legal(state) : [],
    result: state ? g.result(state) : null,
  };
}

function scheduleBots(t) {
  clearTimeout(botTimers.get(t.id));
  botTimers.delete(t.id);
  if (t.phase !== 'playing' || !t.state) return;
  const g = games.get(t.game);
  const seat = t.state.turn;
  const player = t.seats[seat];
  if (!player || !player.bot) return;
  const timer = setTimeout(() => {
    botTimers.delete(t.id);
    if (t.phase !== 'playing' || !t.state || t.state.turn !== seat) return;
    try {
      const move = g.bot(t.state, Math.random);
      t.state = g.apply(t.state, move);
      t.version += 1;
      if (g.result(t.state)) t.phase = 'finished';
      scheduleBots(t);
    } catch {
      /* fixture: ignore bot failures */
    }
  }, BOT_DELAY_MS);
  botTimers.set(t.id, timer);
}

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}
const fail = (res, status, error) => send(res, status, { error });

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        req.resume(); // drain the rest so the response can still be sent
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) reject(Object.assign(new Error('payload too large'), { status: 413 }));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function seatFromAuth(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  return byToken.get(header.slice(7).trim()) ?? null;
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return fail(res, 400, 'bad url');
  }
  const pathname = url.pathname;
  const tableMatch = pathname.match(/^\/api\/tables\/([^/]+)(?:\/(join|bot|start|move|rematch))?$/);

  try {
    if (req.method === 'GET' && pathname === '/api/games') {
      return send(res, 200, [...games.values()].map((g) => ({ id: g.id, name: g.name, min: g.min, max: g.max })));
    }
    if (req.method === 'GET' && pathname === '/api/tables') {
      return send(
        res,
        200,
        [...tables.values()].map((t) => ({
          id: t.id,
          game: t.game,
          hostName: t.seats[t.hostSeat]?.name ?? '',
          seats: occupied(t),
          max: t.max,
          phase: t.phase,
        })),
      );
    }
    if (req.method === 'POST' && pathname === '/api/tables') {
      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch (err) {
        return fail(res, err.status ?? 400, err.status ? err.message : 'invalid JSON');
      }
      const g = games.get(body?.game);
      if (!g) return fail(res, 400, 'unknown game');
      if (typeof body.name !== 'string' || body.name.trim() === '' || body.name.length > 40) {
        return fail(res, 400, 'name must be a non-empty string');
      }
      if (!Number.isInteger(body.max) || body.max < g.min || body.max > g.max) {
        return fail(res, 400, `max must be an integer in [${g.min}, ${g.max}]`);
      }
      const id = `t${nextTableId++}`;
      const hostToken = newToken();
      const seats = new Array(body.max).fill(null);
      seats[0] = { name: body.name.trim(), bot: false, token: hostToken };
      const table = {
        id,
        game: g.id,
        hostSeat: 0,
        max: body.max,
        phase: 'waiting',
        seats,
        state: null,
        version: 1,
      };
      tables.set(id, table);
      byToken.set(hostToken, { tableId: id, seat: 0 });
      return send(res, 200, { id, token: hostToken });
    }
    if (tableMatch) {
      const t = tables.get(tableMatch[1]);
      if (!t) return fail(res, 404, 'table not found');
      const action = tableMatch[2];

      if (req.method === 'GET' && !action) {
        const seat = seatFromAuth(req);
        if (!seat || seat.tableId !== t.id) return fail(res, 401, 'authorization required');
        return send(res, 200, snapshot(t, seat.seat));
      }
      if (req.method === 'POST' && action === 'join') {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return fail(res, err.status ?? 400, err.status ? err.message : 'invalid JSON');
        }
        if (typeof body?.name !== 'string' || body.name.trim() === '' || body.name.length > 40) {
          return fail(res, 400, 'name must be a non-empty string');
        }
        if (t.phase !== 'waiting') return fail(res, 409, 'table already started');
        if (occupied(t) >= t.max) return fail(res, 409, 'table is full');
        const seat = t.seats.findIndex((s) => s === null);
        const token = newToken();
        t.seats[seat] = { name: body.name.trim(), bot: false, token };
        byToken.set(token, { tableId: t.id, seat });
        t.version += 1;
        return send(res, 200, { id: t.id, token });
      }
      if (req.method === 'POST' && (action === 'bot' || action === 'start' || action === 'rematch')) {
        const seat = seatFromAuth(req);
        if (!seat || seat.tableId !== t.id) return fail(res, 401, 'authorization required');
        if (seat.seat !== t.hostSeat) return fail(res, 403, 'host only');
        try {
          JSON.parse(await readBody(req) || '{}');
        } catch (err) {
          return fail(res, err.status ?? 400, err.status ? err.message : 'invalid JSON');
        }
        const g = games.get(t.game);
        if (action === 'bot') {
          if (t.phase !== 'waiting') return fail(res, 409, 'table already started');
          const seatNo = t.seats.findIndex((s) => s === null);
          if (seatNo === -1) return fail(res, 409, 'no empty seats');
          const token = newToken();
          t.seats[seatNo] = { name: `Bot ${seatNo + 1}`, bot: true, token };
          byToken.set(token, { tableId: t.id, seat: seatNo });
          t.version += 1;
          return send(res, 200, snapshot(t, seat.seat));
        }
        if (action === 'start') {
          if (t.phase !== 'waiting') return fail(res, 409, 'table already started');
          if (occupied(t) < g.min) return fail(res, 409, `need at least ${g.min} players`);
          for (let i = 0; i < t.max; i += 1) {
            if (!t.seats[i]) {
              const token = newToken();
              t.seats[i] = { name: `Bot ${i + 1}`, bot: true, token };
              byToken.set(token, { tableId: t.id, seat: i });
            }
          }
          t.state = g.create(occupied(t), Math.random);
          t.phase = 'playing';
          t.version += 1;
          scheduleBots(t);
          return send(res, 200, snapshot(t, seat.seat));
        }
        // rematch
        if (t.phase !== 'finished') return fail(res, 409, 'game not finished');
        t.state = g.create(occupied(t), Math.random);
        t.phase = 'waiting';
        t.version += 1;
        return send(res, 200, snapshot(t, seat.seat));
      }
      if (req.method === 'POST' && action === 'move') {
        const seat = seatFromAuth(req);
        if (!seat || seat.tableId !== t.id) return fail(res, 401, 'authorization required');
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return fail(res, err.status ?? 400, err.status ? err.message : 'invalid JSON');
        }
        const g = games.get(t.game);
        if (t.phase !== 'playing') return fail(res, 409, 'game not playing');
        if (!t.state || t.state.turn !== seat.seat) return fail(res, 409, 'not your turn');
        if (body?.version !== t.version) return fail(res, 409, 'stale version');
        if (!g.legal(t.state).some((m) => JSON.stringify(m) === JSON.stringify(body?.move))) {
          return fail(res, 422, 'illegal move');
        }
        t.state = g.apply(t.state, body.move);
        t.version += 1;
        if (g.result(t.state)) t.phase = 'finished';
        scheduleBots(t);
        return send(res, 200, snapshot(t, seat.seat));
      }
      return fail(res, 405, 'method not allowed');
    }

    if (req.method === 'GET' && (pathname === '/' || pathname.startsWith('/api/'))) {
      if (pathname.startsWith('/api/')) return fail(res, 404, 'not found');
    }
    if (req.method === 'GET') {
      const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
      const file = path.resolve(PUBLIC_DIR, rel);
      if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) return fail(res, 403, 'forbidden');
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        const ext = path.extname(file);
        res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' });
        return res.end(fs.readFileSync(file));
      }
      return fail(res, 404, 'not found');
    }
    return fail(res, 404, 'not found');
  } catch (err) {
    return fail(res, err.status ?? 500, err.status ? err.message : 'internal error');
  }
});

const port = Number(process.env.PORT || 4173);
server.listen(port, process.env.HOST || '127.0.0.1', () => {
  console.log(`qa fixture server listening on ${port}`);
});
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    for (const timer of botTimers.values()) clearTimeout(timer);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
