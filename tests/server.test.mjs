// Server assignment tests: REST contract, privacy, race safety, bot turns,
// static serving and CLI boot. Fixtures are generated into a temp directory
// at runtime so nothing temporary is committed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { startServer } from '../lib/server.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

// A tiny deterministic game used only for server tests.
const DUEL_SRC = `
export const id = 'duel';
export const name = 'Duel';
export const min = 2;
export const max = 4;

export function create(n, rng = Math.random) {
  return { turn: 0, picks: new Array(n).fill(null), count: n };
}

export function legal(state) {
  return [{ pick: 1 }, { pick: 2 }, { pick: 3 }];
}

export function apply(state, move) {
  const picks = state.picks.slice();
  picks[state.turn] = move.pick;
  return { turn: (state.turn + 1) % state.count, picks, count: state.count };
}

export function result(state) {
  if (state.picks.some((p) => p === null)) return null;
  const hi = Math.max(...state.picks);
  const winners = [];
  state.picks.forEach((p, i) => { if (p === hi) winners.push(i); });
  if (winners.length === 1) return { winners, summary: 'highest pick wins' };
  return { winners: [], summary: 'draw' };
}

export function view(state, seat) {
  return { turn: state.turn, picks: state.picks, spectator: seat === null };
}

export function bot(state, rng = Math.random) {
  return { pick: rng() < 0.5 ? 1 : 2 };
}

export function render() {}
`;

const BROKEN_SRC = `throw new Error('this module must never load');`;
const WRONG_ID_SRC = `export const id = 'not-the-file-name'; export function create(){}
export function legal(){} export function apply(){} export function result(){}
export function view(){} export function bot(){} export function render(){}
export const name='x'; export const min=2; export const max=2;`;

async function makeEnv() {
  const dir = await mkdtemp(path.join(tmpdir(), 'table16-server-'));
  const gamesDir = path.join(dir, 'games');
  const publicDir = path.join(dir, 'public');
  await mkdir(gamesDir, { recursive: true });
  await mkdir(publicDir, { recursive: true });
  await writeFile(path.join(gamesDir, 'duel.mjs'), DUEL_SRC);
  await writeFile(path.join(gamesDir, 'broken.mjs'), BROKEN_SRC);
  await writeFile(path.join(gamesDir, 'wrong-id.mjs'), WRONG_ID_SRC);
  await writeFile(path.join(publicDir, 'index.html'), '<!doctype html><title>Table Sixteen</title>');
  await writeFile(path.join(publicDir, 'lobby.mjs'), 'export const ok = true;');
  await writeFile(path.join(publicDir, '.secret'), 'no');
  const quiet = { warn() {}, error() {}, log() {} };
  const app = await startServer({ port: 0, gamesDir, publicDir, log: quiet, botDelayMs: 5 });
  return { ...app, dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

function finish(t, app) {
  t.after(async () => {
    await app.close();
    await app.cleanup();
  });
}

async function api(app, method, pathname, { body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(app.origin + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* non-JSON response */
  }
  return { status: res.status, json };
}

async function createTable(app, { game = 'duel', name = 'Host', max } = {}) {
  const body = { game, name };
  if (max !== undefined) body.max = max;
  const res = await api(app, 'POST', '/api/tables', { body });
  assert.equal(res.status, 200); // acceptance contract: 200 on create
  assert.ok(res.json.id, 'table id expected');
  assert.ok(res.json.token && res.json.token.length >= 32, 'unguessable token expected');
  return res.json;
}

async function waitFor(app, id, predicate, timeoutMs = 5000, token) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    // Detail snapshots require seat credentials (acceptance contract).
    last = (await api(app, 'GET', `/api/tables/${id}`, { token })).json;
    if (predicate(last)) return last;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`condition not met: ${JSON.stringify(last)}`);
}

test('GET /api/games lists valid games only', async (t) => {
  const app = await makeEnv();
  finish(t, app);
  const res = await api(app, 'GET', '/api/games');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, [{ id: 'duel', name: 'Duel', min: 2, max: 4 }]);
});

test('create, join, list and snapshot lifecycle', async (t) => {
  const app = await makeEnv();
  finish(t, app);

  const host = await createTable(app, { name: 'Ada' });
  let list = (await api(app, 'GET', '/api/tables')).json;
  assert.equal(list.length, 1);
  assert.deepEqual(
    { ...list[0] },
    { id: host.id, game: 'duel', hostName: 'Ada', seats: 1, max: 4, phase: 'waiting' },
  );

  const join = await api(app, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'Bob' } });
  assert.equal(join.status, 200);
  assert.ok(join.json.token);
  assert.notEqual(join.json.token, host.token);

  list = (await api(app, 'GET', '/api/tables')).json;
  assert.equal(list[0].seats, 2);

  const snap = (await api(app, 'GET', `/api/tables/${host.id}`, { token: host.token })).json;
  assert.equal(snap.you, 0);
  assert.equal(snap.host, 0);
  assert.equal(snap.phase, 'waiting');
  assert.deepEqual(snap.players, [{ name: 'Ada', bot: false }, { name: 'Bob', bot: false }, null, null]);
  assert.deepEqual(snap.moves, []);
  assert.equal(snap.view, null, 'no view before start');
  assert.equal(snap.result, null);
  assert.ok(Number.isInteger(snap.version));

  // Full table rejects further joins.
  await api(app, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'Cid' } });
  await api(app, 'POST', `/api/tables/${host.id}/join`, { body: { name: ' Dee' } });
  const fifth = await api(app, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'Eve' } });
  assert.equal(fifth.status, 409);
  assert.ok(fifth.json.error);

  // Public listings never leak tokens.
  const rawList = JSON.stringify((await api(app, 'GET', '/api/tables')).json);
  const rawSnap = JSON.stringify((await api(app, 'GET', `/api/tables/${host.id}`)).json);
  assert.ok(!rawList.includes(host.token) && !rawList.includes(join.json.token));
  assert.ok(!rawSnap.includes(host.token) && !rawSnap.includes(join.json.token));
});

test('concurrent joins on a two seat table: exactly one winner', async (t) => {
  const app = await makeEnv();
  finish(t, app);
  const host = await createTable(app, { max: 2, name: 'Solo' });
  const results = await Promise.all([
    api(app, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'A' } }),
    api(app, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'B' } }),
  ]);
  const ok = results.filter((r) => r.status === 200);
  const full = results.filter((r) => r.status === 409);
  assert.equal(ok.length, 1);
  assert.equal(full.length, 1);
  const snap = (await api(app, 'GET', `/api/tables/${host.id}`, { token: host.token })).json;
  assert.equal(snap.players.filter(Boolean).length, 2);
});

test('create validation', async (t) => {
  const app = await makeEnv();
  finish(t, app);
  assert.equal((await api(app, 'POST', '/api/tables', { body: { game: 'nope', name: 'x' } })).status, 400);
  assert.equal((await api(app, 'POST', '/api/tables', { body: { game: 'duel', name: '  ' } })).status, 400);
  assert.equal((await api(app, 'POST', '/api/tables', { body: { game: 'duel' } })).status, 400);
  assert.equal((await api(app, 'POST', '/api/tables', { body: { game: 'duel', name: 'x', max: 1 } })).status, 400);
  assert.equal((await api(app, 'POST', '/api/tables', { body: { game: 'duel', name: 'x', max: 5 } })).status, 400);
  assert.equal((await api(app, 'POST', '/api/tables', { body: { game: 'duel', name: 'x', max: 9.5 } })).status, 400);
  assert.equal((await api(app, 'GET', '/api/tables/no-such-id')).status, 404);
});

test('move rules: authorization, turn order, stale versions, illegal moves', async (t) => {
  const app = await makeEnv();
  finish(t, app);
  const host = await createTable(app, { max: 2, name: 'Ada' });
  const bob = (await api(app, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'Bob' } })).json;
  const id = host.id;

  // Cannot start below min players.
  const solo = await createTable(app, { name: 'Alone' });
  const early = await api(app, 'POST', `/api/tables/${solo.id}/start`, { body: {}, token: solo.token });
  assert.equal(early.status, 400);

  // Non-host cannot start.
  const notHost = await api(app, 'POST', `/api/tables/${id}/start`, { body: {}, token: bob.token });
  assert.equal(notHost.status, 403);

  const started = await api(app, 'POST', `/api/tables/${id}/start`, { body: {}, token: host.token });
  assert.equal(started.status, 200);
  assert.equal(started.json.phase, 'playing');
  assert.equal(started.json.you, 0);
  assert.deepEqual(started.json.moves, [{ pick: 1 }, { pick: 2 }, { pick: 3 }]);
  const version = started.json.version;

  // Not your turn.
  const wrongTurn = await api(app, 'POST', `/api/tables/${id}/move`, {
    body: { version, move: { pick: 1 } },
    token: bob.token,
  });
  assert.equal(wrongTurn.status, 403);

  // No credentials at all.
  const anon = await api(app, 'POST', `/api/tables/${id}/move`, { body: { version, move: { pick: 1 } } });
  assert.equal(anon.status, 403);

  // Illegal move shape/value.
  const illegal = await api(app, 'POST', `/api/tables/${id}/move`, {
    body: { version, move: { pick: 99 } },
    token: host.token,
  });
  assert.equal(illegal.status, 400);

  // Missing move field.
  const missing = await api(app, 'POST', `/api/tables/${id}/move`, { body: { version }, token: host.token });
  assert.equal(missing.status, 400);

  // Legal move.
  const moved = await api(app, 'POST', `/api/tables/${id}/move`, {
    body: { version, move: { pick: 3 } },
    token: host.token,
  });
  assert.equal(moved.status, 200);
  assert.equal(moved.json.version, version + 1);
  assert.deepEqual(moved.json.moves, []); // now Bob's turn

  // Stale version is rejected.
  const stale = await api(app, 'POST', `/api/tables/${id}/move`, {
    body: { version, move: { pick: 1 } },
    token: host.token,
  });
  assert.equal(stale.status, 409);

  // Concurrent duplicate moves from the same seat: exactly one wins, the
  // other goes stale. Whichever wins, seat 0 already picked 3 so seat 0 wins.
  const [first, second] = await Promise.all([
    api(app, 'POST', `/api/tables/${id}/move`, { body: { version: moved.json.version, move: { pick: 2 } }, token: bob.token }),
    api(app, 'POST', `/api/tables/${id}/move`, { body: { version: moved.json.version, move: { pick: 1 } }, token: bob.token }),
  ]);
  assert.equal([first.status, second.status].filter((s) => s === 200).length, 1);
  assert.equal([first.status, second.status].filter((s) => s === 409).length, 1);

  const winner = first.status === 200 ? first : second;
  assert.equal(winner.json.phase, 'finished');
  assert.deepEqual(winner.json.result.winners, [0]);
  assert.equal(typeof winner.json.result.summary, 'string');
});

test('draw results serialize with empty winners', async (t) => {
  const app = await makeEnv();
  finish(t, app);
  const host = await createTable(app, { max: 2, name: 'Ada' });
  const bob = (await api(app, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'Bob' } })).json;
  let snap = (await api(app, 'POST', `/api/tables/${host.id}/start`, { body: {}, token: host.token })).json;
  snap = (await api(app, 'POST', `/api/tables/${host.id}/move`, {
    body: { version: snap.version, move: { pick: 2 } },
    token: host.token,
  })).json;
  snap = (await api(app, 'POST', `/api/tables/${host.id}/move`, {
    body: { version: snap.version, move: { pick: 2 } },
    token: bob.token,
  })).json;
  assert.equal(snap.phase, 'finished');
  assert.deepEqual(snap.result.winners, []);
});

test('bot turns run on timers and progress the game without input', async (t) => {
  const app = await makeEnv();
  finish(t, app);
  const host = await createTable(app, { max: 2, name: 'Ada' });

  // Adding bots: host only, empty seats only, snapshot returned.
  const forbidden = await api(app, 'POST', `/api/tables/${host.id}/bot`, { body: {} });
  assert.equal(forbidden.status, 403);
  const botRes = await api(app, 'POST', `/api/tables/${host.id}/bot`, { body: {}, token: host.token });
  assert.equal(botRes.status, 200);
  assert.deepEqual(botRes.json.players, [{ name: 'Ada', bot: false }, { name: 'Bot 2', bot: true }]);
  const occupied = await api(app, 'POST', `/api/tables/${host.id}/bot`, { body: {}, token: host.token });
  assert.equal(occupied.status, 409);

  const started = await api(app, 'POST', `/api/tables/${host.id}/start`, { body: {}, token: host.token });
  assert.equal(started.status, 200);
  const v = started.json.version;
  const moved = await api(app, 'POST', `/api/tables/${host.id}/move`, {
    body: { version: v, move: { pick: 3 } },
    token: host.token,
  });
  assert.equal(moved.status, 200);
  // Bot must act on its own via the scheduler.
  const finished = await waitFor(app, host.id, (snap) => snap.phase === 'finished', 5000, host.token);
  assert.deepEqual(finished.result.winners, [0]);
  assert.ok(finished.version > moved.json.version);
});

test('rematch resets the table but keeps seats and tokens', async (t) => {
  const app = await makeEnv();
  finish(t, app);
  const host = await createTable(app, { max: 2, name: 'Ada' });
  const bob = (await api(app, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'Bob' } })).json;

  const notFinished = await api(app, 'POST', `/api/tables/${host.id}/rematch`, { body: {}, token: host.token });
  assert.equal(notFinished.status, 409);

  let snap = (await api(app, 'POST', `/api/tables/${host.id}/start`, { body: {}, token: host.token })).json;
  snap = (await api(app, 'POST', `/api/tables/${host.id}/move`, {
    body: { version: snap.version, move: { pick: 3 } }, token: host.token })).json;
  snap = (await api(app, 'POST', `/api/tables/${host.id}/move`, {
    body: { version: snap.version, move: { pick: 1 } }, token: bob.token })).json;
  assert.equal(snap.phase, 'finished');

  const again = await api(app, 'POST', `/api/tables/${host.id}/rematch`, { body: {}, token: host.token });
  assert.equal(again.status, 200);
  assert.equal(again.json.phase, 'waiting');
  assert.equal(again.json.view, null);
  assert.equal(again.json.result, null);
  assert.deepEqual(again.json.players, [{ name: 'Ada', bot: false }, { name: 'Bob', bot: false }]);

  // Old tokens still identify the same seats and a new game can start.
  const snapA = (await api(app, 'GET', `/api/tables/${host.id}`, { token: host.token })).json;
  assert.equal(snapA.you, 0);
  const restarted = await api(app, 'POST', `/api/tables/${host.id}/start`, { body: {}, token: host.token });
  assert.equal(restarted.status, 200);
  assert.equal(restarted.json.phase, 'playing');
});

test('missing or unknown tokens are rejected on GET detail (acceptance contract)', async (t) => {
  const app = await makeEnv();
  finish(t, app);
  const host = await createTable(app, { name: 'Ada' });
  const bad = await api(app, 'GET', `/api/tables/${host.id}`, { token: 'not-a-real-token' });
  assert.equal(bad.status, 401);
  assert.ok(bad.json.error, 'error body expected');
  const anon = await api(app, 'GET', `/api/tables/${host.id}`);
  assert.equal(anon.status, 401);
  assert.ok(anon.json.error, 'error body expected');
  // A valid token still works.
  const ok = await api(app, 'GET', `/api/tables/${host.id}`, { token: host.token });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.you, 0);
});

test('JSON body handling: invalid JSON, non-object, oversized body', async (t) => {
  const app = await makeEnv();
  finish(t, app);
  const bad = await api(app, 'POST', '/api/tables', { body: '{"game":' });
  assert.equal(bad.status, 400);
  assert.ok(bad.json.error);

  const arr = await api(app, 'POST', '/api/tables', { body: '[1,2,3]' });
  assert.equal(arr.status, 400);

  const huge = await api(app, 'POST', '/api/tables', { body: JSON.stringify({ game: 'duel', name: 'A', pad: 'x'.repeat(40 * 1024) }) });
  assert.equal(huge.status, 413);

  // Empty body on host-only endpoints is accepted as {}.
  const host = await createTable(app, { name: 'Ada' });
  const join = await api(app, 'POST', `/api/tables/${host.id}/join`, { body: {} });
  assert.equal(join.status, 400, 'join without name is invalid');
});

test('static serving with traversal and dotfile protection', async (t) => {
  const app = await makeEnv();
  finish(t, app);

  const index = await fetch(app.origin + '/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  assert.ok((await index.text()).includes('Table Sixteen'));

  const mod = await fetch(app.origin + '/lobby.mjs');
  assert.equal(mod.status, 200);
  assert.match(mod.headers.get('content-type'), /javascript/);

  const traversal1 = await fetch(app.origin + '/%2e%2e/server.mjs');
  assert.ok(traversal1.status === 403 || traversal1.status === 404, `got ${traversal1.status}`);
  const traversal2 = await fetch(app.origin + '/..%2f..%2fetc%2fpasswd');
  assert.ok(traversal2.status === 403 || traversal2.status === 404, `got ${traversal2.status}`);

  const dot = await fetch(app.origin + '/.secret');
  assert.equal(dot.status, 404);

  const missing = await fetch(app.origin + '/nope.txt');
  assert.equal(missing.status, 404);

  const post = await fetch(app.origin + '/index.html', { method: 'POST' });
  assert.equal(post.status, 405);
  const apiErr = await (await fetch(app.origin + '/api/unknown')).json();
  assert.ok(apiErr.error);
});

test('server.mjs boots as a CLI on an ephemeral port and serves the API', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'table16-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'duel.mjs'), DUEL_SRC);
  await mkdir(path.join(dir, 'public'));
  await writeFile(path.join(dir, 'public', 'index.html'), 'cli');

  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    env: { ...process.env, PORT: '0', GAMES_DIR: dir, PUBLIC_DIR: path.join(dir, 'public') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGKILL'));

  const origin = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('server did not announce a port')), 5000);
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      const m = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${m[1]}`);
      }
    });
    child.on('exit', (code) => reject(new Error(`server exited early with ${code}`)));
  });

  const games = await (await fetch(origin + '/api/games')).json();
  assert.deepEqual(games, [{ id: 'duel', name: 'Duel', min: 2, max: 4 }]);
  const index = await fetch(origin + '/');
  assert.equal(await index.text(), 'cli');

  child.kill('SIGTERM');
});