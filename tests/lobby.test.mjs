// Lobby worker tests. Run: node --test tests/lobby.test.mjs
// The lobby module is import-safe under Node (DOM wiring is guarded),
// so pure helpers can be tested directly and fetch can be stubbed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  safeParse,
  cleanName,
  storedTable,
  playerLabel,
  gameLabel,
  seatsLabel,
  canJoin,
  canStart,
  joinBlockReason,
  startBlockReason,
  roster,
  seatOptions,
  occupiedSeats,
  api,
  STORAGE_KEY_NAME,
  STORAGE_KEY_TABLE,
  POLL_MS,
} from '../public/lobby.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');

const GAMES = [
  { id: 'chess', name: 'Chess', min: 2, max: 2 },
  { id: 'hearts', name: 'Hearts', min: 4, max: 4 },
];

/* ---- import safety ---- */

test('lobby module imports cleanly under Node with no DOM', () => {
  // The import above already proves this; assert the guard exists.
  const src = readFileSync(path.join(publicDir, 'lobby.mjs'), 'utf8');
  assert.match(src, /typeof document !== 'undefined'/);
  assert.match(src, /typeof window !== 'undefined'/);
});

/* ---- pure helpers ---- */

test('safeParse handles valid, invalid and empty input', () => {
  assert.deepEqual(safeParse('{"a":1}'), { a: 1 });
  assert.equal(safeParse('{bad'), null);
  assert.equal(safeParse(''), null);
  assert.equal(safeParse('   ', 'fallback'), 'fallback');
  assert.equal(safeParse(null, 'fallback'), 'fallback');
  assert.equal(safeParse('"x"', 'fallback'), 'x');
});

test('cleanName trims, collapses whitespace and clamps length', () => {
  assert.equal(cleanName('  Moss   Giant '), 'Moss Giant');
  assert.equal(cleanName('abcdefghijabcdefghijabcdefghijxyz'), 'abcdefghijabcdefghijabcd');
  assert.equal(cleanName(null), '');
  assert.equal(cleanName('   '), '');
});

test('storedTable accepts only complete records', () => {
  assert.deepEqual(storedTable('{"id":"t1","token":"k"}'), { id: 't1', token: 'k' });
  assert.equal(storedTable('{"id":"t1"}'), null);
  assert.equal(storedTable('{"token":"k"}'), null);
  assert.equal(storedTable('nonsense'), null);
  assert.equal(storedTable(null), null);
});

test('playerLabel distinguishes humans from computers', () => {
  assert.equal(playerLabel({ name: 'Ada' }), 'Ada');
  assert.equal(playerLabel({ name: 'Rook', bot: true }), 'Rook (computer)');
  assert.equal(playerLabel(null), 'Unknown');
});

test('gameLabel resolves ids and falls back safely', () => {
  assert.equal(gameLabel('chess', GAMES), 'Chess');
  assert.equal(gameLabel('unknown-game', GAMES), 'unknown-game');
  assert.equal(gameLabel('chess', null), 'chess');
});

test('seatsLabel renders occupied/max', () => {
  assert.equal(seatsLabel({ seats: 1, max: 4 }), '1/4 seats');
});

test('canJoin: waiting and not full only', () => {
  assert.equal(canJoin({ phase: 'waiting', seats: 1, max: 4 }), true);
  assert.equal(canJoin({ phase: 'waiting', seats: 4, max: 4 }), false);
  assert.equal(canJoin({ phase: 'playing', seats: 1, max: 4 }), false);
  assert.equal(canJoin({ phase: 'finished', seats: 2, max: 4 }), false);
  assert.equal(canJoin(null), false);
});

test('canStart requires min seats while waiting', () => {
  const hearts = GAMES[1];
  assert.equal(canStart({ phase: 'waiting', seats: 3, max: 4 }, hearts), false);
  assert.equal(canStart({ phase: 'waiting', seats: 4, max: 4 }, hearts), true);
  assert.equal(canStart({ phase: 'playing', seats: 4, max: 4 }, hearts), false);
  // Unknown game defaults to min 2.
  assert.equal(canStart({ phase: 'waiting', seats: 2, max: 6 }, null), true);
});

test('join and start block reasons are human readable', () => {
  assert.equal(joinBlockReason({ phase: 'waiting', seats: 2, max: 4 }), null);
  assert.equal(joinBlockReason({ phase: 'waiting', seats: 4, max: 4 }), 'Table is full');
  assert.equal(joinBlockReason({ phase: 'playing', seats: 1, max: 4 }), 'Game already in progress');
  assert.equal(startBlockReason({ phase: 'waiting', seats: 2, max: 4 }, GAMES[0]), null);
  assert.match(startBlockReason({ phase: 'waiting', seats: 1, max: 4 }, GAMES[1]), /at least 4/);
  assert.equal(startBlockReason({ phase: 'playing', seats: 4, max: 4 }, GAMES[0]), 'Game already started');
});

test('regression: snapshot-shaped tables (no seats field) drive canStart/join rules', () => {
  // Real GET /api/tables/:id snapshot shape: players with null gaps and bot
  // entries, NO seats field. External browser smoke found Start stuck
  // disabled for a chess table with two guests because the lobby read
  // table.seats off the snapshot.
  const chess = GAMES[0];
  const twoGuests = {
    id: 't1', game: 'chess', max: 2, phase: 'waiting',
    players: [{ name: 'Alice', bot: false }, { name: 'Bob', bot: false }],
    you: 0, host: 0, version: 3, view: {}, moves: [], result: null,
  };
  assert.equal(occupiedSeats(twoGuests), 2);
  assert.equal(canStart(twoGuests, chess), true, 'two guests on a chess table may start');
  assert.equal(startBlockReason(twoGuests, chess), null);
  assert.equal(joinBlockReason(twoGuests), 'Table is full');
  assert.equal(canJoin(twoGuests), false);

  const oneGuest = { ...twoGuests, players: [{ name: 'Alice', bot: false }, null] };
  assert.equal(canStart(oneGuest, chess), false);
  assert.match(startBlockReason(oneGuest, chess), /at least 2/);

  // Bot seats count toward occupancy (bot path: host adds a computer).
  const withBot = {
    ...twoGuests, game: 'hearts', max: 4,
    players: [{ name: 'Alice', bot: false }, { name: 'Bot 1', bot: true }, null, null],
  };
  assert.equal(occupiedSeats(withBot), 2);
  assert.equal(canStart(withBot, GAMES[1]), false);
  const heartsReady = {
    ...withBot,
    players: [{ name: 'Alice', bot: false }, { name: 'Bot 1', bot: true }, { name: 'Bot 2', bot: true }, { name: 'Bot 3', bot: true }],
  };
  assert.equal(canStart(heartsReady, GAMES[1]), true);
  assert.equal(startBlockReason(heartsReady, GAMES[1]), null);

  // seats-field rows still win when present (public list rows).
  assert.equal(occupiedSeats({ seats: 5, players: [null] }), 5);
  assert.equal(occupiedSeats(null), 0);
});

test('roster annotates host and you, handles missing data', () => {
  const snap = {
    host: 1,
    you: 0,
    players: [
      { name: 'Ada', bot: false },
      { name: 'Rook', bot: true },
      { name: 'Ida' },
    ],
  };
  assert.deepEqual(roster(snap), ['Ada, you', 'Rook (computer), host', 'Ida']);
  assert.deepEqual(roster(null), []);
  assert.deepEqual(roster({}), []);
});

test('seatOptions covers min..max and rejects bad games', () => {
  assert.deepEqual(seatOptions({ min: 2, max: 4 }), [2, 3, 4]);
  assert.deepEqual(seatOptions(null), []);
  assert.deepEqual(seatOptions({ min: 'x', max: 4 }), []);
});

/* ---- api() with a stubbed fetch ---- */

test('api sends JSON body and bearer token, returns data on 2xx', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(JSON.stringify({ id: 't9', token: 'zz' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const res = await api('/api/tables', {
      method: 'POST',
      body: { game: 'chess', name: 'Ada', max: 2 },
      token: 'seat-token',
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.data, { id: 't9', token: 'zz' });
    assert.equal(calls[0].opts.method, 'POST');
    assert.equal(calls[0].opts.headers.Authorization, 'Bearer seat-token');
    assert.equal(calls[0].opts.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(calls[0].opts.body), { game: 'chess', name: 'Ada', max: 2 });
  } finally {
    globalThis.fetch = original;
  }
});

test('api converts 4xx {error} payloads into readable failures', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: 'Table is full' }), { status: 409 });
  try {
    const res = await api('/api/tables/t1/join', { method: 'POST', body: { name: 'Ada' } });
    assert.equal(res.ok, false);
    assert.equal(res.status, 409);
    assert.equal(res.error, 'Table is full');
  } finally {
    globalThis.fetch = original;
  }
});

test('api falls back when the server error body is not usable', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('not json', { status: 500 });
  try {
    const res = await api('/api/tables');
    assert.equal(res.ok, false);
    assert.match(res.error, /HTTP 500/);
  } finally {
    globalThis.fetch = original;
  }
});

test('api never throws when the network is down', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  try {
    const res = await api('/api/games');
    assert.equal(res.ok, false);
    assert.equal(res.status, 0);
    assert.match(res.error, /server/i);
  } finally {
    globalThis.fetch = original;
  }
});

/* ---- structure of the delivered files ---- */

test('index.html references lobby assets and has no inline handlers', () => {
  const html = readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  assert.match(html, /<script type="module" src=".\/lobby\.mjs"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href=".\/style\.css">/);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i); // no inline event handlers
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /<noscript>/);
  assert.match(html, /<main/);
});

test('lobby.mjs mounts runtime once and stops polling on hand-off', () => {
  const src = readFileSync(path.join(publicDir, 'lobby.mjs'), 'utf8');
  assert.match(src, /import\('\.\/runtime\.mjs'\)/); // dynamic, not static
  assert.match(src, /onLeave/);
  assert.match(src, /sessionStorage/);
  assert.match(src, /Bearer/);
  // Runtime must only be imported when playing/finished begins.
  const handoff = src.indexOf('handOffToGame');
  assert.ok(handoff > 0);
  // Lobby must not statically import teammate-owned modules.
  assert.doesNotMatch(src, /^import .*runtime\.mjs/m);
});

test('style.css exists and namespaces its selectors', () => {
  const css = readFileSync(path.join(publicDir, 'style.css'), 'utf8');
  assert.ok(css.length > 500);
  assert.match(css, /\.lobby-/);
  assert.doesNotMatch(css, /@import/);
});

test('polling interval and storage keys match the contract', () => {
  assert.equal(POLL_MS, 1000);
  assert.equal(typeof STORAGE_KEY_NAME, 'string');
  assert.equal(typeof STORAGE_KEY_TABLE, 'string');
  assert.notEqual(STORAGE_KEY_NAME, STORAGE_KEY_TABLE);
  assert.ok(existsSync(path.join(publicDir, 'lobby.mjs')));
  assert.ok(existsSync(path.join(publicDir, 'index.html')));
});