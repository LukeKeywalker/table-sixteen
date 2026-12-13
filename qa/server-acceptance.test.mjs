// Table Sixteen QA acceptance suite: server & multiplayer lifecycle.
// Runs against the real implementation (server.mjs) when present, otherwise
// against the bundled fixture double so the suite is self-verifiable.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  assertErrorResponse,
  openServer,
  pollUntil,
  req,
} from './helpers.mjs';

let server;
let base;
let game; // catalog entry used by these tests
let kind;

before(async () => {
  server = await openServer();
  base = server.url;
  kind = server.kind;
  const catalog = await req(base, 'GET', '/api/games');
  assert.equal(catalog.status, 200, 'GET /api/games should be 200');
  assert.ok(Array.isArray(catalog.json) && catalog.json.length > 0, 'catalog must be a non-empty array');
  game = catalog.json[0];
  if (kind === 'fixture') {
    // Diagnostic only; node:test surfaces this in TAP output.
    console.error('[qa] real server.mjs absent; lifecycle tests run against qa/fixture/server.mjs');
  }
});

after(async () => {
  await server?.stop();
});

async function createTable(overrides = {}) {
  const res = await req(base, 'POST', '/api/tables', {
    body: { game: game.id, name: overrides.name ?? 'Host Guest', max: overrides.max ?? game.max },
  });
  assert.equal(res.status, 200, `create table failed: ${res.status} ${res.text}`);
  assert.equal(typeof res.json.id, 'string');
  assert.equal(typeof res.json.token, 'string');
  assert.ok(res.json.token.length >= 16, 'seat token should be unguessably long');
  return res.json;
}

async function snapshot(id, token) {
  const res = await req(base, 'GET', `/api/tables/${id}`, { token });
  assert.equal(res.status, 200, `snapshot failed: ${res.status} ${res.text}`);
  return res.json;
}

describe('server acceptance (multiplayer lifecycle)', () => {
  test('catalog entries have id, name, min, max', async () => {
    const res = await req(base, 'GET', '/api/games');
    assert.equal(res.status, 200);
    for (const entry of res.json) {
      assert.equal(typeof entry.id, 'string');
      assert.equal(typeof entry.name, 'string');
      assert.ok(Number.isInteger(entry.min) && Number.isInteger(entry.max));
      assert.ok(entry.min >= 1 && entry.min <= entry.max, `bad bounds for ${entry.id}`);
    }
  });

  test('unknown API routes return 4xx with {error}', async () => {
    const res = await req(base, 'GET', '/api/definitely-not-a-route');
    assertErrorResponse(res, 'unknown api route');
  });

  test('invalid table creation is rejected server-side', async () => {
    const cases = [
      [{ game: 'no-such-game', name: 'A', max: 2 }, 'unknown game'],
      [{ game: game.id, name: '', max: game.max }, 'empty name'],
      [{ game: game.id, name: 'A', max: game.min - 1 }, 'max below min'],
      [{ game: game.id, name: 'A', max: game.max + 1 }, 'max above game max'],
      [{ game: game.id, name: 'A', max: 'two' }, 'non-integer max'],
    ];
    for (const [body, what] of cases) {
      const res = await req(base, 'POST', '/api/tables', { body });
      assertErrorResponse(res, `create with ${what}`);
    }
  });

  test('oversized JSON bodies are rejected', async () => {
    const res = await fetch(`${base}/api/tables`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ game: game.id, name: 'x'.repeat(200_000), max: game.max }),
    });
    assert.ok(res.status >= 400 && res.status < 500, `expected 4xx for oversized body, got ${res.status}`);
    await res.arrayBuffer();
  });

  test('join, snapshot shape, and credential isolation', async () => {
    const host = await createTable({ name: 'Alice' });
    const join = await req(base, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'Bob' } });
    assert.equal(join.status, 200, `join failed: ${join.status} ${join.text}`);
    assert.equal(join.json.id, host.id);
    assert.notEqual(join.json.token, host.token, 'each seat gets a distinct credential');

    const snap = await snapshot(host.id, host.token);
    for (const key of ['id', 'game', 'max', 'phase', 'players', 'you', 'host', 'version', 'view', 'moves', 'result']) {
      assert.ok(key in snap, `snapshot missing ${key}`);
    }
    assert.equal(snap.you, 0, 'you is a zero-based seat number');
    assert.equal(snap.host, 0);
    assert.equal(snap.phase, 'waiting');
    assert.deepEqual(snap.players[0], { name: 'Alice', bot: false });
    assert.deepEqual(snap.players[1], { name: 'Bob', bot: false });
    assert.ok(Array.isArray(snap.moves));
    assert.ok(Number.isInteger(snap.version));

    // Bob sees himself, not Alice.
    const bobSnap = await snapshot(host.id, join.json.token);
    assert.equal(bobSnap.you, 1);

    // No seat credentials leak into any other response body (the join reply
    // itself is the delivery channel for Bob's token, so it is excluded).
    for (const r of [await req(base, 'GET', '/api/tables'), snap, bobSnap]) {
      const text = JSON.stringify(r.json ?? r);
      assert.ok(!text.includes(host.token), 'host token must not appear in responses');
      assert.ok(!text.includes(join.json.token), 'join token must not appear in responses');
    }

    // Wrong or missing credentials are rejected.
    assertErrorResponse(await req(base, 'GET', `/api/tables/${host.id}`), 'detail without token');
    assertErrorResponse(await req(base, 'POST', `/api/tables/${host.id}/move`, { token: 'guess-me', body: { version: 1, move: 1 } }), 'garbage token');
  });

  test('public table list exposes seats count but not private data', async () => {
    const host = await createTable({ name: 'Listed Guest' });
    const res = await req(base, 'GET', '/api/tables');
    assert.equal(res.status, 200);
    const row = res.json.find((t) => t.id === host.id);
    assert.ok(row, 'new table must appear in public list');
    assert.equal(row.seats, 1, 'seats is the occupied count');
    assert.equal(row.max, host.max ?? game.max);
    assert.equal(row.hostName, 'Listed Guest');
    assert.equal(row.phase, 'waiting');
    const text = JSON.stringify(res.json);
    assert.ok(!text.includes(host.token), 'public list must not contain tokens');
    assert.ok(!('view' in row) && !('moves' in row), 'public list must not contain views or moves');
  });

  test('full-table race: concurrent joins all succeed with unique credentials', async () => {
    const host = await createTable({ name: 'Racer' });
    const needed = game.max - 1;
    assert.ok(needed >= 1, 'game must allow more than one player for the race test');
    const joins = await Promise.all(
      Array.from({ length: needed }, (_, i) =>
        req(base, 'POST', `/api/tables/${host.id}/join`, { body: { name: `Racer ${i + 2}` } }),
      ),
    );
    for (const [i, res] of joins.entries()) {
      assert.equal(res.status, 200, `join ${i} failed: ${res.status} ${res.text}`);
    }
    const tokens = [host.token, ...joins.map((r) => r.json.token)];
    assert.equal(new Set(tokens).size, tokens.length, 'tokens must be unique');
    const list = await req(base, 'GET', '/api/tables');
    const row = list.json.find((t) => t.id === host.id);
    assert.equal(row.seats, game.max, 'occupied count must equal max after the race');
    // Joining a full table is rejected.
    assertErrorResponse(
      await req(base, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'Late' } }),
      'join full table',
    );
  });

  test('start rules: min occupancy and host-only', async () => {
    if (game.min < 2) return; // cannot test under-occupancy with min 1
    const solo = await createTable({ name: 'Solo' });
    assertErrorResponse(await req(base, 'POST', `/api/tables/${solo.id}/start`, { token: solo.token, body: {} }), 'start below min');
    // Non-host cannot start.
    const join = await req(base, 'POST', `/api/tables/${solo.id}/join`, { body: { name: 'Secondo' } });
    assert.equal(join.status, 200);
    assertErrorResponse(
      await req(base, 'POST', `/api/tables/${solo.id}/start`, { token: join.json.token, body: {} }),
      'non-host start',
    );
    assertErrorResponse(await req(base, 'POST', `/api/tables/${solo.id}/start`, { body: {} }), 'start without token');
  });

  test('moves: illegal, stale, and unauthorized actions are rejected; legal moves advance', async () => {
    const host = await createTable({ name: 'Mover' });
    const join = await req(base, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'Counter' } });
    assert.equal(join.status, 200);
    const start = await req(base, 'POST', `/api/tables/${host.id}/start`, { token: host.token, body: {} });
    assert.equal(start.status, 200, `start failed: ${start.status} ${start.text}`);
    assert.equal(start.json.phase, 'playing');

    const snap0 = await snapshot(host.id, host.token);
    assert.ok(snap0.moves.length > 0, 'active seat must receive legal moves');
    const turnSeat = snap0.you;
    const version = snap0.version;

    // Illegal move.
    assertErrorResponse(
      await req(base, 'POST', `/api/tables/${host.id}/move`, { token: host.token, body: { version, move: { nonsense: true } } }),
      'illegal move',
    );
    // Stale version.
    assertErrorResponse(
      await req(base, 'POST', `/api/tables/${host.id}/move`, { token: host.token, body: { version: version - 1, move: snap0.moves[0] } }),
      'stale move',
    );
    // Missing version.
    assertErrorResponse(
      await req(base, 'POST', `/api/tables/${host.id}/move`, { token: host.token, body: { move: snap0.moves[0] } }),
      'move without version',
    );
    // The inactive seat cannot move for the active one.
    const inactiveToken = turnSeat === 0 ? join.json.token : host.token;
    assertErrorResponse(
      await req(base, 'POST', `/api/tables/${host.id}/move`, { token: inactiveToken, body: { version, move: snap0.moves[0] } }),
      'move out of turn',
    );

    // Legal move succeeds and bumps the version; opponent now sees moves.
    const moved = await req(base, 'POST', `/api/tables/${host.id}/move`, {
      token: host.token,
      body: { version, move: snap0.moves[0] },
    });
    assert.equal(moved.status, 200, `legal move failed: ${moved.status} ${moved.text}`);
    assert.ok(moved.json.version > version, 'version must increase');
    const other = await snapshot(host.id, join.json.token);
    assert.ok(Array.isArray(other.moves), 'opponent snapshot must expose moves array');

    // Concurrent same-version race: let seat 1 reply, then race seat 0's turn.
    const snapB = await snapshot(host.id, join.json.token);
    if (snapB.phase === 'playing' && snapB.moves.length > 0) {
      await req(base, 'POST', `/api/tables/${host.id}/move`, {
        token: join.json.token,
        body: { version: snapB.version, move: snapB.moves[0] },
      });
    }
    const snapA = await snapshot(host.id, host.token);
    if (snapA.phase === 'playing' && snapA.moves.length > 0) {
      const [r1, r2] = await Promise.all([
        req(base, 'POST', `/api/tables/${host.id}/move`, { token: host.token, body: { version: snapA.version, move: snapA.moves[0] } }),
        req(base, 'POST', `/api/tables/${host.id}/move`, { token: host.token, body: { version: snapA.version, move: snapA.moves[snapA.moves.length - 1] } }),
      ]);
      const okCount = [r1, r2].filter((r) => r.status >= 200 && r.status < 300).length;
      const badCount = [r1, r2].filter((r) => r.status >= 400).length;
      assert.equal(okCount + badCount, 2, 'both responses must be decisive');
      assert.equal(okCount, 1, `exactly one concurrent move must win, got ok=${okCount}`);
    }
  });

  test('AI: bots take their scheduled turns without client action', async () => {
    const host = await createTable({ name: 'AIfarm' });
    const addBot = await req(base, 'POST', `/api/tables/${host.id}/bot`, { token: host.token, body: {} });
    assert.equal(addBot.status, 200, `adding a bot failed: ${addBot.status} ${addBot.text}`);
    // Fill any remaining seats with humans; rejection is fine when the table is full.
    await req(base, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'Human' } });
    const start = await req(base, 'POST', `/api/tables/${host.id}/start`, { token: host.token, body: {} });
    assert.equal(start.status, 200, `start failed: ${start.status} ${start.text}`);
    const startVersion = start.json.version;
    // Keep playing the human seat; the bot seat must move on its own between
    // our moves, bumping the version at least twice past the start.
    const observed = await pollUntil(
      async () => {
        const s = await snapshot(host.id, host.token);
        if (s.phase === 'playing' && s.moves.length > 0) {
          await req(base, 'POST', `/api/tables/${host.id}/move`, {
            token: host.token,
            body: { version: s.version, move: s.moves[0] },
          });
        }
        return s.version >= startVersion + 2 || s.phase === 'finished' || !!s.result;
      },
      { timeout: 6000, interval: 150 },
    );
    assert.ok(observed, 'scheduled AI turn did not produce progress within 6s');
  });

  test('play to completion, then rematch is host-only and resets to waiting', async () => {
    const host = await createTable({ name: 'Finisher' });
    const join = await req(base, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'Challenger' } });
    assert.equal(join.status, 200);
    const start = await req(base, 'POST', `/api/tables/${host.id}/start`, { token: host.token, body: {} });
    assert.equal(start.status, 200);

    // Play until a result appears. The seat with non-empty moves is active.
    const tokens = [host.token, join.json.token];
    let result = null;
    for (let step = 0; step < 500 && !result; step += 1) {
      let played = false;
      for (const token of tokens) {
        const s = await snapshot(host.id, token);
        if (s.result) {
          result = s.result;
          break;
        }
        if (s.phase !== 'playing' || s.moves.length === 0) continue;
        const res = await req(base, 'POST', `/api/tables/${host.id}/move`, {
          token,
          body: { version: s.version, move: s.moves[0] },
        });
        if (res.status === 200) played = true;
      }
      if (!played && !result) {
        const s = await snapshot(host.id, host.token);
        assert.ok(s.result || s.phase === 'finished', 'game stuck with no result and no legal move');
      }
    }
    assert.ok(result, 'game did not finish within 500 moves');
    assert.ok(Array.isArray(result.winners), 'result.winners must be an array');
    assert.equal(typeof result.summary, 'string');

    const finalSnap = await snapshot(host.id, host.token);
    assert.equal(finalSnap.phase, 'finished');

    // Non-host cannot rematch; wrong phase rejected.
    assertErrorResponse(
      await req(base, 'POST', `/api/tables/${host.id}/rematch`, { token: join.json.token, body: {} }),
      'non-host rematch',
    );
    const rematch = await req(base, 'POST', `/api/tables/${host.id}/rematch`, { token: host.token, body: {} });
    assert.equal(rematch.status, 200, `rematch failed: ${rematch.status} ${rematch.text}`);
    assert.equal(rematch.json.phase, 'waiting');
    assert.equal(rematch.json.result, null);
    // A second rematch before finishing is rejected.
    assertErrorResponse(
      await req(base, 'POST', `/api/tables/${host.id}/rematch`, { token: host.token, body: {} }),
      'rematch while waiting',
    );
  });

  test('hidden information: public data never carries hands, decks, or tokens', async () => {
    const host = await createTable({ name: 'Privacy' });
    const join = await req(base, 'POST', `/api/tables/${host.id}/join`, { body: { name: 'Peeker' } });
    assert.equal(join.status, 200);
    const start = await req(base, 'POST', `/api/tables/${host.id}/start`, { token: host.token, body: {} });
    assert.equal(start.status, 200);
    const snap0 = await snapshot(host.id, host.token);
    const snap1 = await snapshot(host.id, join.json.token);
    const publicList = await req(base, 'GET', '/api/tables');
    const everything = JSON.stringify([snap0, snap1, publicList.json]);
    for (const secret of [host.token, join.json.token]) {
      assert.ok(!everything.includes(secret), 'token leaked into snapshots or public list');
    }
    // Per-seat views must be safe JSON and stable across calls.
    assert.deepEqual(JSON.parse(JSON.stringify(snap0.view)), snap0.view, 'view must round-trip through JSON');
    assert.equal(
      JSON.stringify((await snapshot(host.id, host.token)).view),
      JSON.stringify(snap0.view),
      'view must be deterministic for the same seat and state',
    );
  });

  test('table not found and malformed bodies return {error} 4xx', async () => {
    assertErrorResponse(await req(base, 'GET', '/api/tables/t-does-not-exist', { token: 'x' }), 'missing table');
    const res = await fetch(`${base}/api/tables`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    assert.ok(res.status >= 400 && res.status < 500);
    const json = await res.json().catch(() => null);
    assert.ok(json && typeof json.error === 'string', 'malformed JSON must yield {error}');
  });
});
