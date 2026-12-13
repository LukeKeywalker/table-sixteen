// Tests for the Go game module (public/games/go.mjs).
// Run with: node --test tests/go.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  id,
  name,
  min,
  max,
  create,
  legal,
  apply,
  result,
  view,
  bot,
  render,
  areaScore,
  coordName,
} from '../public/games/go.mjs';

// Deterministic seeded rng (mulberry32) for reproducible bot games.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const N = 9;
const idx = (r, c) => r * N + c;
const EMPTY = 0;
const BLACK = 1;
const WHITE = 2;

function hasCell(moves, r, c) {
  return moves.some((m) => m.cell === idx(r, c));
}
function hasPass(moves) {
  return moves.some((m) => m.pass === true);
}

/** Build a state directly on the board (for fixture positions in tests). */
function fixture(pairs, turn = 0, history = null) {
  const board = new Array(N * N).fill(EMPTY);
  for (const [r, c, color] of pairs) board[idx(r, c)] = color;
  const state = create(2);
  state.board = board;
  state.turn = turn;
  state.history = history ?? [board.join('')];
  return state;
}

/** Apply a scripted sequence of moves, asserting each is legal. */
function play(state, moves) {
  let s = state;
  for (const m of moves) {
    const legalMoves = legal(s);
    assert.ok(
      legalMoves.some((x) => JSON.stringify(x) === JSON.stringify(m)),
      `scripted move ${JSON.stringify(m)} must be legal`,
    );
    s = apply(s, m);
  }
  return s;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

// ---------------------------------------------------------------- basics --

test('exports match the shared contract', () => {
  assert.equal(id, 'go');
  assert.equal(name, 'Go');
  assert.equal(min, 2);
  assert.equal(max, 2);
  for (const fn of [create, legal, apply, result, view, bot, render]) {
    assert.equal(typeof fn, 'function');
  }
  assert.equal(render.length >= 3, true);
});

test('create returns a JSON-safe state with numeric turn', () => {
  const state = create(2);
  assert.equal(typeof state.turn, 'number');
  assert.equal(state.turn, 0);
  assert.equal(state.size, 9);
  assert.equal(state.board.length, 81);
  assert.ok(state.board.every((v) => v === EMPTY));
  assert.equal(state.passes, 0);
  assert.deepEqual(state.captures, [0, 0]);
  assert.deepEqual(state.history, [new Array(81).fill(0).join('')]);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(state)));
});

test('legal on the empty board offers every point plus pass, all distinct', () => {
  const state = create(2);
  const moves = legal(state);
  assert.equal(moves.length, 82); // 81 intersections + one pass
  const keys = moves.map((m) => JSON.stringify(m));
  assert.equal(new Set(keys).size, keys.length, 'legal moves must be distinct');
  assert.ok(hasPass(moves));
  assert.ok(hasCell(moves, 4, 4));
  assert.ok(hasCell(moves, 0, 0));
});

test('occupied points are never offered', () => {
  const s = play(create(2), [{ cell: idx(4, 4) }]);
  const moves = legal(s);
  assert.ok(!hasCell(moves, 4, 4));
  assert.throws(() => apply(s, { cell: idx(4, 4) }), /occupied/i);
});

test('coordinate names follow the Go convention (no letter I)', () => {
  assert.equal(coordName(idx(0, 0)), 'A9');
  assert.equal(coordName(idx(0, 8)), 'J9');
  assert.equal(coordName(idx(8, 0)), 'A1');
  assert.equal(coordName(idx(4, 4)), 'E5');
});

// -------------------------------------------------------------- captures --

test('a surrounded single stone is captured and removed', () => {
  let s = create(2);
  // B (0,1), W (0,0), B (1,0): White's corner stone loses its last liberty.
  s = play(s, [
    { cell: idx(0, 1) },
    { cell: idx(0, 0) },
    { cell: idx(1, 0) },
  ]);
  assert.equal(s.board[idx(0, 0)], EMPTY, 'captured stone must be removed');
  assert.equal(s.captures[0], 1, 'Black capture counter');
  assert.equal(s.captures[1], 0);
  assert.equal(s.passes, 0);
  assert.equal(s.turn, 1, 'turn alternated B->W->B, White to move');
});

test('multi-stone groups are captured together', () => {
  // White corner group (0,0)+(0,1) has its single liberty at (0,2).
  const s = fixture([
    [0, 0, WHITE],
    [0, 1, WHITE],
    [1, 0, BLACK],
    [1, 1, BLACK],
    [2, 0, BLACK],
  ], 1); // White to move
  const after = play(s, [
    { cell: idx(8, 8) }, // W distant move
    { cell: idx(0, 2) }, // B captures both White stones
  ]);
  assert.equal(after.board[idx(0, 0)], EMPTY);
  assert.equal(after.board[idx(0, 1)], EMPTY);
  assert.equal(after.captures[0], 2);
  assert.equal(after.captures[1], 0);
});

test('capture happens before suicide check: capture move is legal', () => {
  // Black stone at (1,2) would have zero neighbours of its own colour, but it
  // captures the White stone at (1,1), which restores a liberty.
  const s = fixture([
    [0, 1, BLACK],
    [0, 2, WHITE],
    [1, 0, BLACK],
    [1, 1, WHITE],
    [1, 3, WHITE],
    [2, 1, BLACK],
    [2, 2, WHITE],
  ], 0);
  const moves = legal(s);
  assert.ok(hasCell(moves, 1, 2), 'capture move must be offered');
  const after = apply(s, { cell: idx(1, 2) });
  assert.equal(after.board[idx(1, 1)], EMPTY, 'White stone captured');
  assert.equal(after.board[idx(1, 2)], BLACK);
  assert.equal(after.captures[0], 1);
});

// --------------------------------------------------------------- suicide --

test('suicide moves are illegal and rejected by apply', () => {
  let s = create(2);
  // White builds a corner pocket at (0,0): stones at (0,1) and (1,0).
  s = play(s, [
    { cell: idx(8, 8) }, // B
    { cell: idx(0, 1) }, // W
    { cell: idx(8, 7) }, // B
    { cell: idx(1, 0) }, // W
  ]);
  // Black to move: (0,0) would be an isolated one-stone group with zero
  // liberties and captures nothing — suicide.
  const moves = legal(s);
  assert.ok(!hasCell(moves, 0, 0), 'suicide point must not be legal');
  assert.throws(() => apply(s, { cell: idx(0, 0) }), /suicide/i);
});

test('filling an enemy-surrounded pocket stays illegal for the attacker', () => {
  // A two-point pocket at (0,0)+(0,1)? No — use an isolated point whose
  // neighbours are ALL White stones of a large distant group, so placing a
  // Black stone there connects to nothing and captures nothing.
  const s = fixture([
    [0, 1, WHITE],
    [1, 0, WHITE],
    [1, 1, WHITE],
    [2, 1, WHITE],
    [1, 2, WHITE],
    [3, 1, WHITE],
    [2, 2, BLACK],
  ], 0); // Black to move
  const moves = legal(s);
  assert.ok(!hasCell(moves, 0, 0), 'isolated suicide point must not be legal');
  // (1,1) is occupied; verify a neighbouring empty point next to only White
  // is also refused: (0,2)? neighbours (0,1)W,(1,2)W,(0,3)empty -> not suicide.
  // Instead confirm the legal alternative (0,3) IS offered.
  assert.ok(hasCell(moves, 0, 3));
});

// ------------------------------------------------------- ko / superko ----

function koFixture(turn = 0) {
  return fixture([
    [0, 1, BLACK],
    [0, 2, WHITE],
    [1, 0, BLACK],
    [1, 1, WHITE],
    [1, 3, WHITE],
    [2, 1, BLACK],
    [2, 2, WHITE],
  ], turn);
}

test('ko: immediate recapture is forbidden by positional superko', () => {
  const s0 = koFixture(0);
  // Black captures at (1,2).
  const s1 = apply(s0, { cell: idx(1, 2) });
  assert.equal(s1.board[idx(1, 1)], EMPTY);
  assert.equal(s1.captures[0], 1);
  // White may not immediately recapture at (1,1): it recreates the earlier
  // position, which positional superko forbids.
  const moves = legal(s1);
  assert.ok(!hasCell(moves, 1, 1), 'ko recapture must be illegal');
  assert.throws(() => apply(s1, { cell: idx(1, 1) }), /superko|repeat/i);
  // A ko threat elsewhere is fine.
  assert.ok(hasCell(moves, 8, 8));
});

test('ko: recapture becomes legal after a tenuki exchange', () => {
  const s1 = apply(koFixture(0), { cell: idx(1, 2) }); // B captures
  const s = play(s1, [
    { cell: idx(8, 8) }, // W plays elsewhere
    { pass: true }, // B passes (tenuki)
  ]);
  // The position has changed, so recapturing the ko is now legal.
  const moves = legal(s);
  assert.ok(hasCell(moves, 1, 1), 'recapture must be legal after the exchange');
  const after = apply(s, { cell: idx(1, 1) });
  assert.equal(after.board[idx(1, 2)], EMPTY, 'Black ko stone captured');
  assert.equal(after.captures[1], 1);
});

test('superko covers positions older than the last one, not just simple ko', () => {
  // Current position: White pair (0,0)+(0,1) with one liberty at (0,2),
  // surrounded by Black. A capture at (0,2) would leave a position that
  // already occurred earlier in this game's (fixture) history, so it must be
  // rejected even though it is not a simple ko.
  const current = [
    [0, 0, WHITE],
    [0, 1, WHITE],
    [1, 0, BLACK],
    [1, 1, BLACK],
    [0, 2, BLACK], // placeholder so the liberty is elsewhere
  ];
  // Rebuild properly: liberty at (0,2), everything else sealed.
  const board = new Array(N * N).fill(EMPTY);
  board[idx(0, 0)] = WHITE;
  board[idx(0, 1)] = WHITE;
  board[idx(1, 0)] = BLACK;
  board[idx(1, 1)] = BLACK;
  board[idx(0, 3)] = BLACK;
  board[idx(1, 2)] = BLACK; // (0,2)'s lower neighbour
  const target = new Array(N * N).fill(EMPTY);
  target[idx(0, 2)] = BLACK; // the position AFTER Black captures at (0,2)
  target[idx(1, 0)] = BLACK;
  target[idx(1, 1)] = BLACK;
  target[idx(1, 2)] = BLACK;
  target[idx(0, 3)] = BLACK;
  const s = create(2);
  s.board = board;
  s.turn = 0;
  // History pretends the captured shape already occurred before.
  s.history = [board.join(''), target.join('')];
  const moves = legal(s);
  assert.ok(!hasCell(moves, 0, 2), 'capture recreating an old position is banned');
  assert.throws(() => apply(s, { cell: idx(0, 2) }), /superko|repeat/i);
});

// ------------------------------------------------- pass, ending, scoring --

test('pass toggles the turn and a second pass ends the game', () => {
  let s = create(2);
  s = play(s, [{ cell: idx(4, 4) }]);
  assert.equal(s.turn, 1);
  s = play(s, [{ pass: true }]);
  assert.equal(s.turn, 0);
  assert.equal(s.passes, 1);
  assert.equal(result(s), null, 'one pass does not end the game');
  s = play(s, [{ pass: true }]);
  assert.equal(s.passes, 2);
  assert.ok(result(s) !== null, 'two passes end the game');
  assert.deepEqual(legal(s), [], 'no legal moves after the game');
  assert.throws(() => apply(s, { pass: true }), /over/i);
  assert.throws(() => apply(s, { cell: idx(0, 0) }), /over/i);
});

test('a stone resets the pass counter', () => {
  let s = create(2);
  s = play(s, [{ pass: true }]); // W passes
  s = play(s, [{ cell: idx(2, 2) }]); // B plays: counter resets
  assert.equal(s.passes, 0);
  assert.equal(result(s), null);
});

test('empty board after two passes scores 0.5 komi for White', () => {
  const s = play(create(2), [{ pass: true }, { pass: true }]);
  const r = result(s);
  assert.deepEqual(r.winners, [1]);
  assert.match(r.summary, /White wins by 5\.5/);
});

test('area scoring: walls, territory and komi', () => {
  // Black wall on column 3, White wall on column 5. Columns 0-2 are Black
  // territory (27), columns 6-8 are White territory (27).
  const pairs = [];
  for (let r = 0; r < N; r++) {
    pairs.push([r, 3, BLACK]);
    pairs.push([r, 5, WHITE]);
  }
  const s = fixture(pairs, 0);
  s.passes = 2;
  const score = areaScore(s.board);
  assert.equal(score.black, 9 + 27);
  assert.equal(score.white, 9 + 27);
  const res = result(s);
  assert.deepEqual(res.winners, [1], 'White wins on komi');
  assert.match(res.summary, /White wins by 5\.5/);
});

test('dame regions between two colours count for nobody', () => {
  // A single empty point touching both a Black and a White stone is neutral.
  const s = fixture([
    [4, 3, BLACK],
    [4, 5, WHITE],
  ], 0);
  s.passes = 2;
  const score = areaScore(s.board);
  assert.equal(score.black, 1);
  assert.equal(score.white, 1);
  assert.equal(score.dame, 79);
  const res = result(s);
  // Black 1 vs White 1 + 5.5 komi.
  assert.deepEqual(res.winners, [1]);
});

test('view is safe, deterministic, seat-scoped and token-free', () => {
  const state = play(create(2), [{ cell: idx(2, 2) }]);
  const v0 = view(state, 0);
  const v1 = view(state, 1);
  const vs = view(state, null);
  assert.deepEqual(JSON.parse(JSON.stringify(v0)), v0);
  assert.deepEqual(JSON.parse(JSON.stringify(v1)), v1);
  assert.deepEqual(JSON.parse(JSON.stringify(vs)), vs);
  assert.equal(JSON.stringify(view(state, 0)), JSON.stringify(v0), 'deterministic');
  assert.ok(!/token/i.test(JSON.stringify(v0)));
  assert.equal(v0.yourTurn, false, 'seat 0 is not on turn after moving');
  assert.equal(v1.yourTurn, true);
  assert.equal(vs.yourTurn, false);
  assert.equal(vs.yourColor, null);
  assert.equal(v0.yourColorName, 'Black');
  assert.equal(v1.komi, 5.5);
  assert.equal(typeof v0.estimate.black, 'number');
});

// ------------------------------------------------------- immutability ----

test('apply never mutates the input state (works on frozen state)', () => {
  let s = create(2);
  s = play(s, [{ cell: idx(2, 2) }, { cell: idx(6, 6) }]);
  const frozen = deepFreeze(structuredClone(s));
  const before = JSON.stringify(frozen);
  const next = apply(frozen, { cell: idx(4, 4) });
  assert.notEqual(next, frozen, 'apply must return a NEW state');
  assert.equal(JSON.stringify(frozen), before, 'input must be untouched');
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(next)));
  const afterPass = apply(deepFreeze(structuredClone(next)), { pass: true });
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(afterPass)));
});

// ------------------------------------------------------- invalid moves ----

test('invalid move shapes are rejected', () => {
  const s = create(2);
  const bad = [
    null,
    undefined,
    'x',
    {},
    { cell: -1 },
    { cell: 81 },
    { cell: 1.5 },
    { cell: '3' },
    { pass: 'yes' },
    { pass: true, cell: 3 },
  ];
  for (const m of bad) {
    assert.throws(() => apply(s, m), undefined, `apply must reject ${JSON.stringify(m)}`);
    assert.ok(
      !legal(s).some((x) => JSON.stringify(x) === JSON.stringify(m)),
      `legal() must not contain ${JSON.stringify(m)}`,
    );
  }
});

// ------------------------------------------------------------------ bot --

test('bot returns a legal move on the empty board', () => {
  const s = create(2);
  const move = bot(s, mulberry32(1));
  assert.ok(legal(s).some((m) => JSON.stringify(m) === JSON.stringify(move)));
  assert.equal(typeof move.cell, 'number');
});

test('bot passes instead of filling its own eye', () => {
  // Board is Black with two eyes at (0,0) and (8,8); Black to move.
  const board = new Array(N * N).fill(BLACK);
  board[idx(0, 0)] = EMPTY;
  board[idx(8, 8)] = EMPTY;
  const s = create(2);
  s.board = board;
  s.turn = 0;
  s.history = [board.join('')];
  const moves = legal(s);
  assert.equal(moves.length, 3, 'two eye points plus pass');
  assert.deepEqual(bot(s, mulberry32(3)), { pass: true });
});

test('bot passes when its only good stone move is filling its own eye', () => {
  // Black owns the board. A small White group in the corner has exactly one
  // eye at (0,0) and one outside liberty at (0,3); every other empty point
  // is suicide for White. White to move: filling the eye is legal but makes
  // the group self-atari, so the bot should pass.
  const board = new Array(N * N).fill(BLACK);
  for (const [r, c] of [[0, 1], [1, 0], [1, 1], [0, 2]]) board[idx(r, c)] = WHITE;
  board[idx(0, 0)] = EMPTY; // White eye
  board[idx(0, 3)] = EMPTY; // White's other liberty
  board[idx(8, 7)] = EMPTY; // Black keeps plenty of air elsewhere
  board[idx(8, 8)] = EMPTY;
  const s = create(2);
  s.board = board;
  s.turn = 1;
  s.history = [board.join('')];
  const moves = legal(s);
  assert.ok(hasCell(moves, 0, 0), 'eye fill is legal (connects, group has air)');
  assert.ok(hasCell(moves, 0, 3), 'the liberty point is legal too (connects via the eye)');
  assert.equal(moves.length, 5, 'eye, liberty, and the two Black-air points, plus pass');
  assert.deepEqual(bot(s, mulberry32(5)), { pass: true }, 'bot should not fill eyes');
});

test('bot rescues its own group in atari', () => {
  // Black pair (4,4)+(4,5) has exactly one liberty left at (4,6).
  // Extending there gives the group air; the bot must play it, not pass.
  const s = fixture([
    [4, 4, BLACK],
    [4, 5, BLACK],
    [3, 4, WHITE],
    [3, 5, WHITE],
    [5, 4, WHITE],
    [5, 5, WHITE],
    [4, 3, WHITE],
    [6, 4, WHITE],
    [6, 5, WHITE],
  ], 0); // Black to move
  const move = bot(s, mulberry32(11));
  assert.deepEqual(move, { cell: idx(4, 6) }, 'bot should extend to save the group');
});

test('seeded bot tournaments are legal, immutable, deterministic and finite', () => {
  const MOVE_CAP = 3000;
  for (const seed of [1, 2, 7, 42]) {
    let state = create(2, mulberry32(seed));
    const trace = [];
    let res = null;
    let steps = 0;
    for (; steps < MOVE_CAP; steps++) {
      res = result(state);
      if (res) break;
      const moves = legal(state);
      const keys = moves.map((m) => JSON.stringify(m));
      assert.equal(new Set(keys).size, keys.length, 'legal moves must be distinct');
      const move = bot(state, mulberry32(seed * 1000 + steps));
      assert.ok(
        keys.includes(JSON.stringify(move)),
        `seed ${seed} step ${steps}: bot move ${JSON.stringify(move)} is illegal`,
      );
      const before = JSON.stringify(state);
      const next = apply(deepFreeze(structuredClone(state)), move);
      assert.equal(JSON.stringify(state), before, 'apply must not mutate input');
      state = next;
      trace.push(JSON.stringify(state));
    }
    assert.ok(res, `seed ${seed}: no result within ${MOVE_CAP} moves (took ${steps})`);
    assert.ok(Array.isArray(res.winners));
    assert.equal(typeof res.summary, 'string');
    for (const w of res.winners) {
      assert.ok(Number.isInteger(w) && w >= 0 && w < 2);
    }
    assert.equal(new Set(res.winners).size, res.winners.length);

    // Determinism: replaying with the same seed yields the same trace.
    let state2 = create(2, mulberry32(seed));
    const trace2 = [];
    let done = false;
    for (let step = 0; step < MOVE_CAP && !done; step++) {
      if (result(state2)) {
        done = true;
        break;
      }
      state2 = apply(state2, bot(state2, mulberry32(seed * 1000 + step)));
      trace2.push(JSON.stringify(state2));
    }
    assert.deepEqual(trace2, trace, `bot play must be deterministic (seed ${seed})`);
    console.log(`[go] seed ${seed}: finished in ${steps} moves — ${res.summary}`);
  }
});

// --------------------------------------------------------------- render --

test('render is exported with the render(root, view, moves, send) shape', () => {
  assert.equal(typeof render, 'function');
  assert.ok(render.length >= 3);
  // The successful import above already proves there is no DOM access at
  // module load time (node has no document).
});
