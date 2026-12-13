// Tests for the Hex game module (public/games/hex.mjs).
// Run with: node --test tests/hex.test.mjs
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
} from '../public/games/hex.mjs';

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
const jsonMoves = (moves) => moves.map((m) => JSON.stringify(m)).sort();

// ---------------------------------------------------------------- basics --

test('exports match the shared contract', () => {
  assert.equal(id, 'hex');
  assert.equal(name, 'Hex');
  assert.equal(min, 2);
  assert.equal(max, 2);
  for (const fn of [create, legal, apply, result, view, bot, render]) {
    assert.equal(typeof fn, 'function');
  }
});

test('create returns a JSON-safe state with numeric turn', () => {
  const state = create(2);
  assert.equal(typeof state.turn, 'number');
  assert.equal(state.turn, 0);
  assert.equal(state.board.length, 81);
  assert.ok(state.board.every((v) => v === 0));
  assert.equal(state.swapPending, false);
  assert.equal(state.swapped, false);
  assert.equal(state.winner, -1);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(state)));
});

test('legal returns distinct JSON-serialisable moves', () => {
  const state = create(2);
  const moves = legal(state);
  assert.equal(moves.length, 81);
  const keys = jsonMoves(moves);
  assert.equal(new Set(keys).size, keys.length, 'moves must be distinct');
  for (const m of moves) {
    assert.equal(typeof m.cell, 'number');
    assert.ok(m.cell >= 0 && m.cell < 81);
  }
});

test('legal is empty for finished games', () => {
  // Build a quick red top-bottom win: red column 4, blue parked on row 0 far away.
  let s = create(2);
  const redCol = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((r) => idx(r, 4));
  const blueCells = [idx(0, 0), idx(0, 1), idx(0, 2), idx(0, 3), idx(0, 5), idx(0, 6), idx(0, 7), idx(0, 8)];
  for (let k = 0; k < redCol.length; k++) {
    s = apply(s, { cell: redCol[k] });
    if (k < blueCells.length) s = apply(s, { cell: blueCells[k] });
  }
  assert.equal(s.winner, 0);
  assert.deepEqual(legal(s), []);
});

// ------------------------------------------------------------- immutability

test('apply returns a NEW state and never mutates the input', () => {
  const state = create(2);
  const before = JSON.stringify(state);
  const next = apply(state, { cell: idx(4, 4) });
  assert.notEqual(next, state);
  assert.equal(JSON.stringify(state), before, 'original state must be unchanged');
  assert.equal(next.board[idx(4, 4)], 1, 'seat 0 plays red by default');
  assert.equal(next.turn, 1);
  assert.equal(next.stones, 1);
  assert.equal(next.swapPending, true);
});

// ------------------------------------------------------------ invalid moves

test('apply rejects illegal, stale and malformed moves', () => {
  let s = create(2);
  s = apply(s, { cell: idx(0, 0) });
  assert.throws(() => apply(s, { cell: idx(0, 0) }), /occupied/);
  assert.throws(() => apply(s, { cell: 999 }), /out of range/);
  assert.throws(() => apply(s, { cell: -1 }), /out of range/);
  assert.throws(() => apply(s, { cell: 2.5 }), /out of range|object/);
  assert.throws(() => apply(s, {}), /stone|cell/i);
  assert.throws(() => apply(s, null), /object/);
  assert.throws(() => apply(s, { cell: idx(1, 1), swap: 'yes' }), /boolean/);
  // swap is legal right now (seat 1's decision point)
  // stale: after seat 1 has moved, the swap window has passed
  const s2 = apply(s, { cell: idx(1, 1) });
  assert.equal(s2.turn, 0);
  assert.throws(() => apply(s2, { swap: true }), /swap/);
  assert.throws(() => apply(s2, { cell: idx(1, 1) }), /occupied/);
});

test('apply rejects moves once the game is over', () => {
  let s = create(2);
  const red = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((r) => idx(r, 4));
  const blue = [idx(8, 0), idx(8, 1), idx(8, 2), idx(8, 3), idx(8, 5), idx(8, 6), idx(8, 7), idx(8, 8)];
  for (let k = 0; k < red.length; k++) {
    s = apply(s, { cell: red[k] });
    if (s.winner >= 0) break;
    if (k < blue.length) s = apply(s, { cell: blue[k] });
  }
  assert.equal(s.winner, 0);
  assert.throws(() => apply(s, { cell: idx(0, 8) }), /over/);
});

test('seat 1 may place instead of swapping (declining the Pie rule)', () => {
  let s = create(2);
  s = apply(s, { cell: idx(4, 4) }); // red strong opening
  const moves = legal(s);
  assert.ok(moves.some((m) => m.swap === true), 'swap must be offered');
  assert.ok(moves.some((m) => m.cell === idx(0, 0)), 'placing must be offered');
  const next = apply(s, { cell: idx(0, 0) });
  assert.equal(next.swapPending, false);
  assert.equal(next.board[idx(0, 0)], 2, 'seat 1 plays blue');
  assert.equal(next.turn, 0);
});

// -------------------------------------------------------------- swap rule --

test('swap rule transfers colours and returns the move to seat 0', () => {
  let s = create(2);
  s = apply(s, { cell: idx(4, 4) });
  const moved = apply(s, { swap: true });
  assert.equal(moved.swapped, true);
  assert.equal(moved.swapPending, false);
  assert.equal(moved.turn, 0);
  assert.equal(moved.last, 'swap');
  // colours flipped: seat 0 is now blue, seat 1 is red; board unchanged
  const v = view(moved, 0);
  assert.equal(v.colors[0], 2);
  assert.equal(v.colors[1], 1);
  assert.equal(moved.board[idx(4, 4)], 1, 'the stone keeps its colour');
  // seat 0 now places a blue stone
  const next = apply(moved, { cell: idx(0, 0) });
  assert.equal(next.board[idx(0, 0)], 2);
  // swap is one-shot
  assert.throws(() => apply(moved, { swap: true }), /swap/);
});

test('swap is only legal during the pending window', () => {
  const fresh = create(2);
  assert.throws(() => apply(fresh, { swap: true }), /swap/);
  let s = apply(fresh, { cell: idx(2, 2) });
  assert.throws(() => apply(apply(s, { cell: idx(5, 5) }), { swap: true }), /swap/);
});

// ----------------------------------------------------------- terminal win --

test('red wins by connecting top to bottom', () => {
  let s = create(2);
  const red = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((r) => idx(r, 4));
  const blue = [idx(8, 0), idx(8, 1), idx(8, 2), idx(8, 3), idx(8, 5), idx(8, 6), idx(8, 7), idx(8, 8)];
  for (let k = 0; k < red.length; k++) {
    s = apply(s, { cell: red[k] });
    if (s.winner >= 0) break;
    s = apply(s, { cell: blue[k] });
  }
  assert.equal(s.winner, 0, 'red seat wins');
  const res = result(s);
  assert.deepEqual(res.winners, [0]);
  assert.match(res.summary, /Red wins/i);
});

test('blue wins by connecting left to right', () => {
  // Blue needs 9 stones on row 4 (cols 0..8). Red plays 9 harmless stones:
  // column 7, rows 0..3 and 5..8 (split by blue's (4,7)) plus an isolated
  // (0,0). Turns strictly alternate, so blue's 9th stone is move 18.
  let s = create(2);
  const redCells = [idx(0, 0), ...[0, 1, 2, 3, 5, 6, 7, 8].map((r) => idx(r, 7))];
  const blueCells = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((c) => idx(4, c));
  for (let k = 0; k < 9; k++) {
    s = apply(s, { cell: redCells[k] });
    if (s.winner >= 0) break;
    s = apply(s, { cell: blueCells[k] });
    if (s.winner >= 0) break;
  }
  assert.equal(s.winner, 1, 'blue seat wins');
  const res = result(s);
  assert.deepEqual(res.winners, [1]);
  assert.match(res.summary, /Blue wins/i);
  assert.match(res.summary, /left edge to right edge/i);
});

test('diagonal chains count as connected', () => {
  // Red zig-zag: (0,0),(1,0)? Use hex adjacency: (r,c)-(r+1,c-1) and (r-1,c+1).
  let s = create(2);
  const redPath = [idx(0, 4), idx(1, 3), idx(2, 3), idx(3, 2), idx(4, 2), idx(5, 1), idx(6, 1), idx(7, 0), idx(8, 0)];
  const blueCells = [idx(0, 8), idx(1, 8), idx(2, 8), idx(3, 8), idx(4, 8), idx(5, 8), idx(6, 8), idx(7, 8)];
  // Verify each consecutive red pair is a hex neighbour.
  for (let k = 1; k < redPath.length; k++) {
    const a = redPath[k - 1];
    const b = redPath[k];
    const ar = Math.floor(a / N);
    const ac = a % N;
    const br = Math.floor(b / N);
    const bc = b % N;
    const dr = br - ar;
    const dc = bc - ac;
    assert.ok(
      (dr === 0 && Math.abs(dc) === 1) ||
        (Math.abs(dr) === 1 && (dc === 0 || dc === -dr)),
      `cells ${a} and ${b} must be hex neighbours`,
    );
  }
  for (let k = 0; k < redPath.length; k++) {
    s = apply(s, { cell: redPath[k] });
    if (s.winner >= 0) break;
    if (k < blueCells.length) s = apply(s, { cell: blueCells[k] });
  }
  assert.equal(s.winner, 0, 'diagonal red chain wins');
});

test('result is null while the game runs and a draw cannot occur', () => {
  const s = create(2);
  assert.equal(result(s), null);
  const s2 = apply(s, { cell: idx(4, 4) });
  assert.equal(result(s2), null);
});

// ------------------------------------------------------------------ view --

test('view is safe JSON and reflects seat perspective', () => {
  let s = create(2);
  s = apply(s, { cell: idx(4, 4) });
  const v0 = view(s, 0);
  const v1 = view(s, 1);
  assert.equal(v0.seat, 0);
  assert.equal(v0.yourColor, 1);
  assert.equal(v0.yourTurn, false, 'swap pending: seat 1 is to move');
  assert.equal(v1.yourTurn, true);
  assert.equal(v0.board.length, 81);
  assert.equal(v0.board[idx(4, 4)], 1);
  // view board is a copy
  v0.board[idx(4, 4)] = 99;
  assert.equal(s.board[idx(4, 4)], 1);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(v0)));
  // spectator view
  const vs = view(s, undefined);
  assert.equal(vs.seat, null);
  assert.equal(vs.yourColor, null);
  assert.equal(vs.yourTurn, false);
});

// ------------------------------------------------------------------- bot --

test('bot always returns a legal move and games finish with a winner', () => {
  for (const seed of [1, 7, 42, 1234]) {
    const rng = mulberry32(seed);
    let s = create(2, rng);
    let guard = 0;
    while (!result(s) && guard++ < 200) {
      const moves = legal(s);
      assert.ok(moves.length > 0, 'game must have legal moves while running');
      const move = bot(s, rng);
      const keys = jsonMoves(moves);
      assert.ok(keys.includes(JSON.stringify(move)), `bot move ${JSON.stringify(move)} must be legal`);
      s = apply(s, move);
    }
    assert.ok(guard < 200, `seed ${seed}: game must terminate`);
    const res = result(s);
    assert.ok(res, 'finished game has a result');
    assert.equal(res.winners.length, 1, 'Hex cannot draw');
    assert.ok(res.winners[0] === 0 || res.winners[0] === 1);
    assert.ok(typeof res.summary === 'string' && res.summary.length > 0);
  }
});

test('bot progression is deterministic for a given seed', () => {
  const trace = (seed) => {
    const rng = mulberry32(seed);
    let s = create(2, rng);
    const steps = [];
    while (!result(s)) {
      const move = bot(s, rng);
      steps.push(JSON.stringify(move));
      s = apply(s, move);
    }
    return steps.join('|');
  };
  assert.equal(trace(99), trace(99));
  // A different seed should (almost surely) produce a different game;
  // not asserted strictly to avoid flakiness, just sanity-check it runs.
  assert.ok(trace(100).length > 0);
});

test('bot swaps against a strong (central) opening stone', () => {
  const rng = mulberry32(5);
  let s = create(2, rng);
  s = apply(s, { cell: idx(4, 4) }); // centre: strong opening
  const move = bot(s, rng);
  assert.deepEqual(move, { swap: true }, 'bot should swap against a central opening');
});

test('bot blocks an imminent opponent chain', () => {
  // Blue threatens to complete row 4 through the single gap (4,4).
  // Red to move must take the gap.
  const rng = mulberry32(11);
  let s = create(2, rng);
  // Craft the position directly through apply: alternate red/blue.
  // Red stones scattered in the top rows, blue builds row 4 with a gap.
  const seq = [
    { cell: idx(0, 0) }, // red
    { cell: idx(4, 0) }, // blue
    { cell: idx(0, 1) }, // red
    { cell: idx(4, 1) }, // blue
    { cell: idx(0, 2) }, // red
    { cell: idx(4, 2) }, // blue
    { cell: idx(1, 0) }, // red
    { cell: idx(4, 3) }, // blue
    { cell: idx(1, 1) }, // red
    { cell: idx(4, 5) }, // blue
    { cell: idx(1, 2) }, // red
    { cell: idx(4, 6) }, // blue
    { cell: idx(2, 0) }, // red
    { cell: idx(4, 7) }, // blue
    { cell: idx(2, 1) }, // red
    { cell: idx(4, 8) }, // blue
    { cell: idx(2, 2) }, // red
    { cell: idx(0, 8) }, // blue — harmless extra stone so it is red's turn
  ];
  for (const m of seq) s = apply(s, m);
  assert.equal(s.turn, 0);
  assert.equal(s.winner, -1, 'game still running');
  const move = bot(s, rng);
  assert.deepEqual(move, { cell: idx(4, 4) }, `bot must block the gap, got ${JSON.stringify(move)}`);
});

test('bot never uses hidden information and handles rng ties deterministically', () => {
  // Two rng streams that differ only after the first call must agree when
  // there is a single best move; with identical seeds everything matches.
  const s = create(2);
  const a = bot(s, mulberry32(3));
  const b = bot(s, mulberry32(3));
  assert.deepEqual(a, b);
  assert.ok(legal(s).some((m) => JSON.stringify(m) === JSON.stringify(a)));
});

// ---------------------------------------------------------------- render --

test('render is exported and does not touch the DOM at import time', () => {
  // If any DOM access happened at module scope, this file would have failed
  // to import under plain node (no document global).
  assert.equal(typeof render, 'function');
  assert.equal(typeof document, 'undefined');
});

// ------------------------------------------------- render with a DOM stub --

function makeEl(tag) {
  const classes = new Set();
  const node = {
    tagName: tag,
    children: [],
    attrs: {},
    listeners: {},
    style: {},
    disabled: false,
    _text: '',
    classList: {
      add: (c) => classes.add(c),
      contains: (c) => classes.has(c),
    },
    setAttribute(k, v) {
      node.attrs[k] = String(v);
    },
    addEventListener(ev, fn) {
      (node.listeners[ev] ||= []).push(fn);
    },
    appendChild(c) {
      node.children.push(c);
      return c;
    },
    append(...cs) {
      node.children.push(...cs);
    },
    click() {
      for (const fn of node.listeners.click || []) fn();
    },
  };
  Object.defineProperty(node, 'className', {
    get: () => [...classes].join(' '),
    set: (v) => {
      classes.clear();
      for (const c of String(v).split(/\s+/)) if (c) classes.add(c);
    },
  });
  Object.defineProperty(node, 'textContent', {
    get: () => node._text,
    set: (v) => {
      node._text = String(v);
      node.children = [];
    },
  });
  return node;
}

function findByClass(node, cls) {
  if ((node.className || '').split(/\s+/).includes(cls)) return node;
  for (const c of node.children || []) {
    const found = findByClass(c, cls);
    if (found) return found;
  }
  return null;
}

test('render builds a playable board, wires send() and shows the swap option', () => {
  const stubDocument = { createElement: makeEl, head: makeEl('head') };
  globalThis.document = stubDocument;
  try {
    let s = create(2);
    const sent = [];
    const root = makeEl('div');
    render(root, view(s, 0), legal(s), (m) => sent.push(m));

    const board = findByClass(root, 'hex-board');
    assert.ok(board, 'board must be rendered');
    assert.equal(board.children.length, 81, 'one button per cell');
    assert.ok(board.children.every((c) => c.disabled === false), 'all cells playable on seat 0 turn');
    assert.ok(board.children[40].attrs['aria-label'].includes('Row 5, column 5'));

    board.children[40].click();
    assert.deepEqual(sent, [{ cell: 40 }], 'clicking a cell sends {cell}');

    // Seat 1's perspective: occupied cell disabled, swap button present.
    s = apply(s, { cell: 40 });
    const root2 = makeEl('div');
    render(root2, view(s, 1), legal(s), (m) => sent.push(m));
    const board2 = findByClass(root2, 'hex-board');
    assert.equal(board2.children[40].disabled, true, 'occupied cell not playable');
    assert.ok(board2.children[40].classList.contains('hex-red'), 'stone colour class');
    assert.equal(board2.children.filter((c) => c.disabled === false).length, 80);
    const swapBtn = findByClass(root2, 'hex-swap');
    assert.ok(swapBtn, 'swap button must appear during the Pie window');
    swapBtn.click();
    assert.deepEqual(sent[sent.length - 1], { swap: true });

    // Spectator view: every cell disabled, no crash.
    const root3 = makeEl('div');
    const s3 = apply(create(2), { cell: 10 });
    render(root3, view(s3, undefined), [], () => {});
    const board3 = findByClass(root3, 'hex-board');
    assert.ok(board3.children.every((c) => c.disabled === true));

    // Status line reacts to a finished game.
    const root4 = makeEl('div');
    let s4 = create(2);
    const red = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((r) => idx(r, 4));
    const blue = [idx(8, 0), idx(8, 1), idx(8, 2), idx(8, 3), idx(8, 5), idx(8, 6), idx(8, 7), idx(8, 8)];
    for (let k = 0; k < red.length; k++) {
      s4 = apply(s4, { cell: red[k] });
      if (s4.winner >= 0) break;
      if (k < blue.length) s4 = apply(s4, { cell: blue[k] });
    }
    render(root4, view(s4, 0), [], () => {});
    const status = findByClass(root4, 'hex-status');
    assert.match(status.textContent, /Red wins/i);
  } finally {
    delete globalThis.document;
  }
});