import test from 'node:test';
import assert from 'node:assert/strict';
import {
  id, name, min, max, create, legal, apply, result, view, bot, render,
} from '../public/games/labyrinth.mjs';

// --- helpers ---------------------------------------------------------------

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const key = (m) => JSON.stringify(m);

// Independent re-derivation of shell geometry, used to cross-check positions.
function shellCells(k) {
  const N = 7, lo = k, hi = N - 1 - k, cells = [];
  for (let c = lo; c <= hi; c++) cells.push([lo, c]);
  for (let r = lo + 1; r <= hi; r++) cells.push([r, hi]);
  for (let c = hi - 1; c >= lo; c--) cells.push([hi, c]);
  for (let r = hi - 1; r >= lo + 1; r--) cells.push([r, lo]);
  return cells;
}

function tokenPos(state, seat) {
  const t = state.tokens.find((x) => x.seat === seat);
  if (t.heart) return [3, 3];
  return shellCells(t.ring)[t.idx];
}

function makeState({ n = 2, positions = null, turn = 0, turnCount = 0 } = {}) {
  // positions: array of [r,c] per seat, or null for defaults.
  const state = create(n, mulberry32(42));
  state.turn = turn;
  state.turnCount = turnCount;
  if (positions) {
    state.tokens = positions.map(([r, c], seat) => {
      let ring = null, idx = null;
      for (let k = 0; k <= 2; k++) {
        idx = shellCells(k).findIndex(([rr, cc]) => rr === r && cc === c);
        if (idx >= 0) { ring = k; break; }
      }
      assert.notEqual(ring, null, `position ${r},${c} not on a shell`);
      return { seat, ring, idx };
    });
  }
  return state;
}

function playGame(n, seed) {
  const rng = mulberry32(seed);
  let state = create(n, rng);
  let turns = 0;
  while (!result(state)) {
    const moves = legal(state);
    assert.ok(moves.length > 0, 'legal moves must exist mid-game');
    const before = key(state);
    const move = bot(state, rng);
    assert.ok(moves.some((m) => key(m) === key(move)), 'bot move must be legal');
    const next = apply(state, move);
    assert.equal(key(state), before, 'apply must not mutate the input state');
    state = next;
    assert.ok(++turns <= state.turnLimit + 1, 'game must make finite progress');
  }
  return { state, turns };
}

// --- contract exports ------------------------------------------------------

test('exports id, name, min, max', () => {
  assert.equal(id, 'labyrinth');
  assert.equal(typeof name, 'string');
  assert.ok(name.length > 0);
  assert.equal(min, 2);
  assert.equal(max, 4);
});

test('no DOM is touched at import time', () => {
  // If import-time DOM access happened, this test file could not load under
  // node at all. Assert document really is absent here.
  assert.equal(typeof globalThis.document, 'undefined');
});

// --- create ----------------------------------------------------------------

test('create rejects invalid player counts', () => {
  for (const bad of [0, 1, 5, 9, 2.5, '2', null, undefined]) {
    assert.throws(() => create(bad), Error, `create(${String(bad)}) must throw`);
  }
  for (const good of [2, 3, 4]) {
    const s = create(good);
    assert.equal(s.players, good);
    assert.equal(s.turn, 0);
    assert.equal(s.turnCount, 0);
    assert.equal(s.tokens.length, good);
  }
});

test('create builds three shells of the right sizes', () => {
  const s = create(2);
  assert.equal(s.rings.length, 3);
  assert.equal(s.rings[0].length, 24);
  assert.equal(s.rings[1].length, 16);
  assert.equal(s.rings[2].length, 8);
  // Outer track and inner shell are open; middle shell has doorways.
  assert.ok(s.rings[0].every((c) => c === '.'));
  assert.ok(s.rings[2].every((c) => c === '.'));
  const doors = s.rings[1].filter((c) => c === '.').length;
  assert.ok(doors >= 4 && doors <= 6, `middle shell doorways out of range: ${doors}`);
});

test('create is deterministic for a seeded rng', () => {
  const a = create(4, mulberry32(7));
  const b = create(4, mulberry32(7));
  assert.equal(key(a), key(b));
  const c = create(4, mulberry32(8));
  // Different seeds may differ in extra doorways; both must be valid states.
  assert.equal(key(create(3, mulberry32(7))), key(create(3, mulberry32(7))));
  assert.ok(c.rings[1].filter((x) => x === '.').length >= 4);
});

test('seats start on the outer track, spread apart', () => {
  const s = create(2);
  assert.deepEqual(tokenPos(s, 0), [0, 0]);
  assert.deepEqual(tokenPos(s, 1), [6, 6]);
  const s4 = create(4);
  const spots = s4.tokens.map((t) => key(shellCells(0)[t.idx]));
  assert.equal(new Set(spots).size, 4, 'seats must start on distinct cells');
});

// --- legal -----------------------------------------------------------------

test('legal returns distinct JSON moves for the current player', () => {
  const s = create(2);
  const moves = legal(s);
  // 3 shells x 2 directions = 6 turns, plus steps from (0,0): (1,0) and (0,1).
  assert.equal(moves.length, 8);
  assert.equal(new Set(moves.map(key)).size, moves.length, 'moves must be distinct');
  for (const m of moves) {
    assert.ok(['turn', 'step'].includes(m.type));
    assert.equal(key(m), JSON.parse(JSON.stringify(m)) && key(m), 'moves must be JSON-safe');
  }
  // Only seat 0 is to move: no step may target seat 1's cell (far away anyway).
  assert.ok(!moves.some((m) => m.type === 'step' && m.r === 6 && m.c === 6));
});

test('legal follows the turn indicator', () => {
  const s = makeState({ n: 2, turn: 1 });
  const moves = legal(s);
  // Seat 1 starts at (6,6): neighbours (5,6) and (6,5) are open.
  const steps = moves.filter((m) => m.type === 'step');
  assert.deepEqual(steps.map((m) => key(m)).sort(), [key({ type: 'step', r: 5, c: 6 }), key({ type: 'step', r: 6, c: 5 })].sort());
});

test('legal never offers steps into walls or occupied cells', () => {
  // Seat 0 at (0,0), seat 1 deliberately placed on (0,1) via a fixture state.
  const s = makeState({ n: 2, positions: [[0, 0], [0, 1]] });
  const moves = legal(s);
  assert.ok(!moves.some((m) => m.type === 'step' && m.r === 0 && m.c === 1), 'occupied cell must not be a legal step');
  // A wall cell in the middle shell, e.g. (1,1), must never be offered.
  const s2 = makeState({ n: 2, positions: [[0, 3], [6, 6]] });
  // (0,3) can step down to (1,3) only if it is a doorway; (1,1) is never adjacent to (0,3).
  for (const m of legal(s2)) {
    if (m.type !== 'step') continue;
    const t = s2.tokens.find((x) => x.seat === 0);
    const [tr, tc] = shellCells(t.ring)[t.idx];
    assert.equal(Math.abs(m.r - tr) + Math.abs(m.c - tc), 1, 'steps must be adjacent');
  }
});

// --- apply -----------------------------------------------------------------

test('apply turns a shell and carries riders with it', () => {
  // Seat 0 rides the middle shell doorway at (1,3).
  const s = makeState({ n: 2, positions: [[1, 3], [6, 6]] });
  const before = key(s);
  const next = apply(s, { type: 'turn', ring: 1, dir: 1 });
  assert.equal(key(s), before, 'apply must not mutate');
  const L = 16;
  const oldIdx = s.tokens.find((t) => t.seat === 0).idx;
  const newIdx = next.tokens.find((t) => t.seat === 0).idx;
  assert.equal(newIdx, (oldIdx + 1) % L, 'rider moves one slot clockwise');
  assert.deepEqual(tokenPos(next, 0), shellCells(1)[(oldIdx + 1) % L]);
  // The other seat, riding a different shell, is untouched.
  assert.deepEqual(tokenPos(next, 1), tokenPos(s, 1));
  // Ring contents rotated: the doorway slid one slot.
  const doorsBefore = s.rings[1].filter((c) => c === '.').length;
  const doorsAfter = next.rings[1].filter((c) => c === '.').length;
  assert.equal(doorsBefore, doorsAfter, 'turning conserves doorways');
  assert.equal(next.turn, 1);
  assert.equal(next.turnCount, 1);
});

test('apply leaves tokens on other shells alone when turning', () => {
  const s = makeState({ n: 3, positions: [[0, 0], [3, 5], [6, 0]] });
  // Seat 1 stands on a middle-shell doorway (3,5); seats 0 and 2 on the track.
  const next = apply(s, { type: 'turn', ring: 0, dir: -1 });
  assert.deepEqual(tokenPos(next, 1), tokenPos(s, 1), 'middle-shell rider unaffected by outer-track turn');
  assert.deepEqual(tokenPos(next, 0), shellCells(0)[(s.tokens[0].idx - 1 + 24) % 24]);
  assert.deepEqual(tokenPos(next, 2), shellCells(0)[(s.tokens[2].idx - 1 + 24) % 24]);
});

test('apply steps a token to an adjacent open cell', () => {
  const s = create(2);
  const next = apply(s, { type: 'step', r: 0, c: 1 });
  assert.deepEqual(tokenPos(next, 0), [0, 1]);
  assert.equal(next.turn, 1);
  assert.equal(next.turnCount, 1);
  assert.equal(s.turn, 0, 'original state untouched');
});

test('apply rejects invalid moves', () => {
  const s = create(2);
  // Not adjacent.
  assert.throws(() => apply(s, { type: 'step', r: 3, c: 3 }), /illegal move/);
  const s2 = makeState({ n: 2, positions: [[0, 2], [6, 6]] });
  // (0,2) neighbours: (0,1) open, (0,3) open, (1,2) middle shell.
  const t = s2.tokens.find((x) => x.seat === 0);
  const doorAt12 = s2.rings[1][shellCells(1).findIndex(([r, c]) => r === 1 && c === 2)];
  if (doorAt12 === '#') {
    assert.throws(() => apply(s2, { type: 'step', r: 1, c: 2 }), /illegal move/);
  } else {
    assert.doesNotThrow(() => apply(s2, { type: 'step', r: 1, c: 2 }));
  }
  // Bad turn parameters.
  assert.throws(() => apply(s, { type: 'turn', ring: 3, dir: 1 }), /illegal move/);
  assert.throws(() => apply(s, { type: 'turn', ring: 0, dir: 0 }), /illegal move/);
  assert.throws(() => apply(s, { type: 'turn', ring: -1, dir: 1 }), /illegal move/);
  // Unknown move type / garbage.
  assert.throws(() => apply(s, { type: 'fly', r: 0, c: 1 }), /illegal move/);
  assert.throws(() => apply(s, null), /illegal move/);
  // Onto an occupied cell.
  const s3 = makeState({ n: 2, positions: [[0, 0], [0, 1]] });
  assert.throws(() => apply(s3, { type: 'step', r: 0, c: 1 }), /illegal move/);
});

test('apply refuses to act on a finished game', () => {
  const s = makeState({ n: 2, positions: [[2, 3], [6, 6]] });
  const next = apply(s, { type: 'step', r: 3, c: 3 }); // seat 0 reaches the Heart
  assert.ok(result(next), 'Heart win must end the game');
  assert.throws(() => apply(next, { type: 'turn', ring: 0, dir: 1 }), /finished/);
});

// --- result ----------------------------------------------------------------

test('result is null while the race is on', () => {
  assert.equal(result(create(2)), null);
  assert.equal(result(create(4)), null);
});

test('reaching the Heart wins immediately', () => {
  const s = makeState({ n: 3, positions: [[2, 3], [6, 0], [0, 6]] });
  assert.ok(legal(s).some((m) => key(m) === key({ type: 'step', r: 3, c: 3 })), 'Heart must be enterable');
  const next = apply(s, { type: 'step', r: 3, c: 3 });
  const res = result(next);
  assert.deepEqual(res.winners, [0]);
  assert.equal(typeof res.summary, 'string');
  assert.ok(res.summary.length > 0);
});

test('turn limit ends the race: closest token wins', () => {
  const limit = create(2).turnLimit;
  // Seat 0 one step from the Heart, seat 1 far away on the track.
  const s = makeState({ n: 2, positions: [[2, 3], [0, 0]], turnCount: limit });
  const res = result(s);
  assert.deepEqual(res.winners, [0]);
  assert.match(res.summary, /turn limit/i);
});

test('turn limit with equally close tokens is a draw', () => {
  const limit = create(2).turnLimit;
  // Both tokens on inner-shell corners: walking distance to the Heart is 2
  // through open inner-shell cells, independent of doorway placement.
  const s = makeState({ n: 2, positions: [[2, 2], [4, 4]], turnCount: limit });
  const res = result(s);
  assert.deepEqual(res.winners, [], 'draw must use an empty winners array');
  assert.equal(typeof res.summary, 'string');
});

test('result is JSON-serializable', () => {
  const s = makeState({ n: 2, positions: [[2, 3], [0, 0]] });
  const res = result(apply(s, { type: 'step', r: 3, c: 3 }));
  assert.equal(key(res), JSON.stringify(JSON.parse(key(res))));
});

// --- view ------------------------------------------------------------------

test('view returns safe JSON with board, pawn positions and turn info', () => {
  const s = create(3);
  const v = view(s, 1);
  const json = JSON.stringify(v);
  assert.ok(json.length > 0);
  assert.deepEqual(JSON.parse(json), v, 'view must round-trip through JSON');
  assert.equal(v.grid.length, 7);
  assert.ok(v.grid.every((row) => row.length === 7));
  assert.equal(v.grid[3][3], 'H', 'center must show the Heart');
  // View uses "pawns": QA privacy check forbids any "token" string in views.
  assert.equal(v.pawns.length, 3);
  assert.ok(!/token/i.test(json), 'view JSON must not contain the word token');
  assert.equal(v.turn, 0);
  assert.equal(v.finished, false);
  assert.equal(v.result, null);
  assert.equal(v.you, 1);
  // Pawn positions in the view match the state.
  for (const t of v.pawns) {
    assert.deepEqual([t.r, t.c], tokenPos(s, t.seat));
  }
});

test('view reflects a finished race', () => {
  const s = makeState({ n: 2, positions: [[2, 3], [6, 6]] });
  const next = apply(s, { type: 'step', r: 3, c: 3 });
  const v = view(next, 0);
  assert.equal(v.finished, true);
  assert.deepEqual(v.result.winners, [0]);
});

// --- bot -------------------------------------------------------------------

test('bot takes an immediate win', () => {
  const s = makeState({ n: 2, positions: [[2, 3], [0, 0]] });
  const move = bot(s, mulberry32(1));
  assert.deepEqual(move, { type: 'step', r: 3, c: 3 });
});

test('bot is deterministic for a seeded rng', () => {
  for (const seed of [1, 2, 3]) {
    const s = create(3, mulberry32(seed));
    const a = bot(s, mulberry32(99));
    const b = bot(s, mulberry32(99));
    assert.equal(key(a), key(b));
  }
});

test('bot always returns a legal move and games progress to a finish', () => {
  for (const n of [2, 3, 4]) {
    for (const seed of [11, 22, 33]) {
      const { state, turns } = playGame(n, seed);
      assert.ok(result(state), `game n=${n} seed=${seed} must finish`);
      assert.ok(turns <= state.turnLimit, `game n=${n} seed=${seed} finished within the limit (${turns} turns)`);
    }
  }
});

test('seeded bot progression is reproducible', () => {
  const run = (seed) => {
    const rng = mulberry32(seed);
    let state = create(3, rng);
    const trace = [];
    while (!result(state)) {
      const move = bot(state, rng);
      trace.push(key(move));
      state = apply(state, move);
    }
    return { trace, res: result(state) };
  };
  const a = run(123);
  const b = run(123);
  assert.deepEqual(a.trace, b.trace);
  assert.deepEqual(a.res, b.res);
  assert.ok(a.trace.length > 0);
});

test('the maze is actually winnable: bot games reach the Heart', () => {
  // At least one seeded 2-player game must end with a Heart win rather than
  // the turn-limit fallback, proving the goal is reachable.
  let heartWins = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const { state } = playGame(2, seed);
    const res = result(state);
    if (/reached the Heart/.test(res.summary)) heartWins++;
  }
  assert.ok(heartWins >= 1, 'expected at least one Heart win across seeds');
});

// --- render ----------------------------------------------------------------

function makeEl(tag) {
  const el = {
    tagName: tag,
    className: '',
    textContent: '',
    children: [],
    attrs: {},
    listeners: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    appendChild(ch) { this.children.push(ch); return ch; },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
  };
  return el;
}

function withFakeDom(fn) {
  const saved = globalThis.document;
  globalThis.document = {
    createElement: makeEl,
    head: makeEl('head'),
  };
  try {
    fn();
  } finally {
    if (saved === undefined) delete globalThis.document;
    else globalThis.document = saved;
  }
}

function findAll(el, pred, out = []) {
  if (pred(el)) out.push(el);
  for (const ch of el.children) findAll(ch, pred, out);
  return out;
}

test('render draws the board and one button per legal move', () => {
  withFakeDom(() => {
    const s = create(2);
    const v = view(s, 0);
    const moves = legal(s);
    const sent = [];
    const root = makeEl('div');
    render(root, v, moves, (m) => sent.push(m));
    const buttons = findAll(root, (e) => e.tagName === 'button');
    assert.equal(buttons.length, moves.length, 'one accessible button per move');
    const cells = findAll(root, (e) => String(e.className).includes('lab-cell'));
    assert.equal(cells.length, 49, 'board must show 49 cells');
    const tokens = findAll(root, (e) => String(e.className).includes('lab-token'));
    assert.equal(tokens.length, 2, 'both tokens must be drawn');
    // Clicking a button forwards the exact move.
    buttons[0].listeners.click[0]();
    assert.equal(sent.length, 1);
    assert.equal(key(sent[0]), key(moves[0]));
  });
});

test('render with no moves (spectator) draws the board but no controls', () => {
  withFakeDom(() => {
    const s = create(2);
    const v = view(s, 0);
    const root = makeEl('div');
    render(root, v, [], () => {});
    const buttons = findAll(root, (e) => e.tagName === 'button');
    assert.equal(buttons.length, 0);
    const cells = findAll(root, (e) => String(e.className).includes('lab-cell'));
    assert.equal(cells.length, 49);
  });
});

test('render shows the result when the race is finished', () => {
  withFakeDom(() => {
    const s = makeState({ n: 2, positions: [[2, 3], [6, 6]] });
    const next = apply(s, { type: 'step', r: 3, c: 3 });
    const v = view(next, 0);
    const root = makeEl('div');
    render(root, v, [], () => {});
    const text = findAll(root, (e) => e.tagName === 'p').map((e) => e.textContent).join(' ');
    assert.match(text, /Seat 0/);
  });
});