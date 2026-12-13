import test from 'node:test';
import assert from 'node:assert/strict';
import {
  id, name, min, max, create, legal, apply, result, view, bot, render, SIZE,
} from '../public/games/gomoku.mjs';

const CELLS = SIZE * SIZE;
const idx = (r, c) => r * SIZE + c;

// Deterministic seeded rng for reproducible tests.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Build a state with a hand-made board (for terminal-scenario tests).
function withBoard(n, board, turn = 0, last = null) {
  const count = board.filter((v) => v !== 0).length;
  return { size: SIZE, players: n, turn, board: board.slice(), last, count };
}

// A full-board pattern with no three-in-a-row anywhere: colour by
// (r + 2c) mod 4 < 2. Rows run A A B B ..., columns and diagonals cap at 2.
function drawPatternBoard() {
  const board = [];
  for (let r = 0; r < SIZE; r += 1) {
    for (let c = 0; c < SIZE; c += 1) {
      board.push(((r + 2 * c) % 4) < 2 ? 1 : 2);
    }
  }
  return board;
}

test('module exports match the contract', () => {
  assert.equal(id, 'gomoku');
  assert.equal(typeof name, 'string');
  assert.ok(name.length > 0);
  assert.equal(min, 2);
  assert.equal(max, 4);
  assert.ok(max >= min);
  for (const fn of [create, legal, apply, result, view, bot, render]) {
    assert.equal(typeof fn, 'function');
  }
});

test('create returns numeric turn and empty 15x15 board', () => {
  const s = create(3);
  assert.equal(s.turn, 0);
  assert.ok(Number.isInteger(s.turn));
  assert.equal(s.board.length, CELLS);
  assert.ok(s.board.every((v) => v === 0));
  assert.equal(s.count, 0);
  assert.throws(() => create(0));
  assert.throws(() => create(1.5));
});

test('legal lists every empty intersection, distinct, and none when finished', () => {
  const s = create(2);
  const moves = legal(s);
  assert.equal(moves.length, CELLS);
  assert.equal(new Set(moves).size, moves.length);

  const s2 = apply(s, idx(7, 7));
  assert.equal(legal(s2).length, CELLS - 1);
  assert.ok(!legal(s2).includes(idx(7, 7)));

  // finished state has no legal moves
  const b = new Array(CELLS).fill(0);
  for (let c = 0; c < 5; c += 1) b[idx(0, c)] = 1;
  const done = withBoard(2, b, 0, idx(0, 4));
  assert.deepEqual(legal(done), []);
});

test('apply returns a NEW state and never mutates the original', () => {
  const s = create(2);
  const boardBefore = s.board.slice();
  const s2 = apply(s, idx(3, 4));
  assert.notEqual(s2, s);
  assert.notEqual(s2.board, s.board);
  assert.deepEqual(s.board, boardBefore, 'original board must not change');
  assert.equal(s2.board[idx(3, 4)], 1);
  assert.equal(s2.turn, 1);
  assert.equal(s2.last, idx(3, 4));
  assert.equal(s2.count, 1);
  // turn cycles back to seat 0 with two players
  const s3 = apply(s2, idx(4, 4));
  assert.equal(s3.turn, 0);
  assert.equal(s3.board[idx(4, 4)], 2);
  // three players cycle 0 -> 1 -> 2 -> 0
  const s4 = apply(apply(apply(create(3), 10), 11), 12);
  assert.equal(s4.turn, 0);
});

test('apply rejects invalid moves', () => {
  const s = create(2);
  assert.throws(() => apply(s, -1));
  assert.throws(() => apply(s, CELLS));
  assert.throws(() => apply(s, 3.5));
  assert.throws(() => apply(s, '50'));
  assert.throws(() => apply(s, null));
  const s2 = apply(s, idx(7, 7));
  assert.throws(() => apply(s2, idx(7, 7)), 'occupied cell must throw');
  // applying after the game is over throws
  const b = new Array(CELLS).fill(0);
  for (let c = 0; c < 5; c += 1) b[idx(2, c)] = 2;
  const done = withBoard(2, b, 0, idx(2, 4));
  assert.throws(() => apply(done, idx(10, 10)));
});

test('result scores horizontal, vertical and both diagonals', () => {
  const cases = [
    { cells: [[0, 3], [0, 4], [0, 5], [0, 6], [0, 7]], label: 'horizontal' },
    { cells: [[4, 10], [5, 10], [6, 10], [7, 10], [8, 10]], label: 'vertical' },
    { cells: [[2, 2], [3, 3], [4, 4], [5, 5], [6, 6]], label: 'diagonal down-right' },
    { cells: [[6, 8], [5, 7], [4, 6], [3, 5], [2, 4]], label: 'diagonal down-left' },
  ];
  for (const { cells, label } of cases) {
    const b = new Array(CELLS).fill(0);
    cells.forEach(([r, c]) => { b[idx(r, c)] = 1; });
    const res = result(withBoard(2, b, 1, idx(...cells[cells.length - 1])));
    assert.ok(res, `${label}: expected a result`);
    assert.deepEqual(res.winners, [0], `${label}: seat 1 wins`);
    assert.equal(typeof res.summary, 'string');
  }
});

test('result: overline counts as a win in freestyle', () => {
  const b = new Array(CELLS).fill(0);
  for (let c = 0; c < 6; c += 1) b[idx(1, c)] = 1;
  const res = result(withBoard(2, b, 0, idx(1, 5)));
  assert.ok(res);
  assert.deepEqual(res.winners, [0]);
});

test('result: four in a row is not a win', () => {
  const b = new Array(CELLS).fill(0);
  for (let c = 0; c < 4; c += 1) b[idx(5, c)] = 1;
  assert.equal(result(withBoard(2, b, 0, idx(5, 3))), null);
});

test('result: full board without five is a draw with empty winners', () => {
  const board = drawPatternBoard();
  const res = result(withBoard(2, board, 0, CELLS - 1));
  assert.ok(res, 'expected a draw result');
  assert.deepEqual(res.winners, []);
  assert.equal(typeof res.summary, 'string');
});

test('view is safe JSON and reflects state', () => {
  const s = apply(create(2), idx(7, 7));
  const v = view(s, 0);
  const round = JSON.parse(JSON.stringify(v));
  assert.deepEqual(round, v);
  assert.equal(v.size, SIZE);
  assert.equal(v.turn, 1);
  assert.equal(v.board[idx(7, 7)], 1);
  assert.equal(v.last, idx(7, 7));
  assert.equal(v.over, false);
  assert.equal(v.winners, null);
  // view must not leak state object identity
  assert.notEqual(v.board, s.board);
});

test('bot returns legal moves and plays a full seeded game to a finish', () => {
  const rng = mulberry32(42);
  const s0 = create(2, rng);
  let s = s0;
  let plies = 0;
  while (result(s) === null) {
    const before = s.board.slice();
    const move = bot(s, rng);
    const allowed = legal(s);
    assert.ok(allowed.includes(move), `bot move ${move} must be legal`);
    s = apply(s, move);
    assert.deepEqual(s.board.slice(0, move), before.slice(0, move), 'earlier cells untouched');
    assert.equal(s.board[move] !== 0, true);
    plies += 1;
    assert.ok(plies <= CELLS, 'game must terminate within 225 plies');
  }
  const res = result(s);
  assert.ok(res);
  assert.ok(Array.isArray(res.winners));
  assert.equal(typeof res.summary, 'string');
  // after finishing, no legal moves remain
  assert.deepEqual(legal(s), []);
  // opening move is the centre on an empty board
  assert.equal(bot(create(2, mulberry32(1)), mulberry32(1)), idx(7, 7));
});

test('bot is deterministic for the same seed and differs across seeds', () => {
  const play = (seed) => {
    let s = create(2, mulberry32(seed));
    const seq = [];
    while (result(s) === null && seq.length < 60) {
      const m = bot(s, mulberry32(seed));
      seq.push(m);
      s = apply(s, m);
    }
    return seq;
  };
  assert.deepEqual(play(7), play(7), 'same seed must replay identically');
  assert.notDeepEqual(play(7), play(99));
});

test('bot takes an immediate win over any other move', () => {
  // Seat 1 has X . X X X (gap at col 2): completing the gap makes six in a
  // row (a win in freestyle). Seat 2 also has a four; the bot must win, not
  // block.
  const b = new Array(CELLS).fill(0);
  b[idx(7, 1)] = 1;
  for (let c = 3; c <= 6; c += 1) b[idx(7, c)] = 1; // gap at (7,2)
  for (let c = 3; c <= 6; c += 1) b[idx(3, c)] = 2; // seat 2 four in a row
  const s = withBoard(2, b, 0, idx(3, 6));
  const move = bot(s, mulberry32(5));
  // (7,2) completes six in a row; (7,7) completes five on the right side.
  assert.ok([idx(7, 2), idx(7, 7)].includes(move), `expected a winning move, got ${move}`);
  const after = apply(s, move);
  assert.ok(result(after), 'the chosen move must end the game as a win');
  assert.deepEqual(result(after).winners, [0]);
});

test('bot blocks an opponent immediate win when it cannot win itself', () => {
  const b = new Array(CELLS).fill(0);
  for (let c = 4; c < 8; c += 1) b[idx(9, c)] = 2; // seat 2 open... four
  b[idx(0, 0)] = 1; b[idx(0, 1)] = 1; // seat 1 weak shape
  const s = withBoard(2, b, 0, idx(0, 1));
  const move = bot(s, mulberry32(3));
  assert.ok([idx(9, 3), idx(9, 8)].includes(move), `expected a blocking move, got ${move}`);
});

test('bot handles three players without stalling', () => {
  const rng = mulberry32(11);
  let s = create(3, rng);
  let plies = 0;
  while (result(s) === null && plies < CELLS) {
    s = apply(s, bot(s, rng));
    plies += 1;
  }
  assert.ok(result(s) !== null || plies === CELLS, 'three-player game must progress');
  assert.ok(plies > 4);
});

test('render is a function and touches no DOM at import time', () => {
  assert.equal(typeof render, 'function');
  // No document access happened during import; a fake root proves render
  // builds DOM through the root's ownerDocument only.
  const made = [];
  const fakeDoc = {
    getElementById: () => null,
    createElement: (tag) => {
      const el = {
        tag, className: '', textContent: '', disabled: false, dataset: {},
        children: [], attributes: {}, listeners: {},
        classList: { add: (c) => { el.className += ` ${c}`; } },
        setAttribute: (k, v) => { el.attributes[k] = v; },
        appendChild: (child) => { el.children.push(child); return child; },
        addEventListener: (ev, fn) => { el.listeners[ev] = fn; },
      };
      made.push(el);
      return el;
    },
    head: { appendChild: () => {} },
  };
  const root = { ownerDocument: fakeDoc, textContent: '', children: [], appendChild(c) { root.children.push(c); } };
  const v = view(create(2), 0);
  const sent = [];
  render(root, v, legal(create(2)), (m) => sent.push(m));
  assert.ok(root.children.length > 0, 'render must populate root');
  const buttons = made.filter((e) => e.tag === 'button');
  assert.equal(buttons.length, CELLS);
  // every button has an accessible label
  assert.ok(buttons.every((b2) => typeof b2.attributes['aria-label'] === 'string'));
  // clicking an enabled cell calls send with its index
  const clickable = buttons.find((b2) => !b2.disabled);
  assert.ok(clickable);
  clickable.listeners.click();
  assert.equal(sent.length, 1);
  assert.equal(sent[0], Number(clickable.dataset.move));
});

test('render with empty moves disables every cell (spectator)', () => {
  const made = [];
  const fakeDoc = {
    getElementById: () => ({}), // styles already present
    createElement: (tag) => {
      const el = {
        tag, className: '', textContent: '', disabled: false, dataset: {},
        children: [], attributes: {},
        classList: { add: () => {} },
        setAttribute: (k, v) => { el.attributes[k] = v; },
        appendChild: (child) => { el.children.push(child); return child; },
        addEventListener: () => {},
      };
      made.push(el);
      return el;
    },
    head: { appendChild: () => {} },
  };
  const root = { ownerDocument: fakeDoc, textContent: '', appendChild: () => {} };
  render(root, view(create(2), 0), [], () => {});
  const buttons = made.filter((e) => e.tag === 'button');
  assert.ok(buttons.every((b2) => b2.disabled));
});

test('state and views are fully JSON serializable', () => {
  const s = create(2);
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  const s2 = apply(s, 112);
  assert.deepEqual(JSON.parse(JSON.stringify(s2)), s2);
});
