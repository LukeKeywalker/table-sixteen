// Tests for the reversi game module. Run: node --test tests/reversi.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as game from '../public/games/reversi.mjs';

const SIZE = 8;
const idx = (r, c) => r * SIZE + c;

// Deterministic seeded rng (mulberry32) for reproducible bot tests.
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

function fillBoard(value) {
  return new Array(SIZE * SIZE).fill(value);
}

function makeState({ turn = 0, board, passCount = 0, moveNumber = 0, lastMove = null }) {
  return { turn, board, lastMove, passCount, moveNumber };
}

function playGame(seed, { maxMoves = 200 } = {}) {
  const rng = mulberry32(seed);
  let state = game.create(2, rng);
  const trace = [];
  let passes = 0;
  for (let step = 0; step < maxMoves; step++) {
    const res = game.result(state);
    if (res) break;
    const legalMoves = game.legal(state);
    assert.ok(legalMoves.length > 0, `seed ${seed}: live state must offer moves`);
    const move = game.bot(state, rng);
    assert.ok(legalMoves.includes(move), `seed ${seed}: bot move ${move} must be legal`);
    const prevTurn = state.turn;
    const next = game.apply(state, move);
    if (next.turn === prevTurn && game.result(next) === null) passes++;
    trace.push(move);
    state = next;
  }
  return { state, trace, passes };
}

test('module exports match the shared contract', () => {
  assert.equal(game.id, 'reversi');
  assert.equal(typeof game.name, 'string');
  assert.ok(game.name.length > 0);
  assert.equal(game.min, 2);
  assert.equal(game.max, 2);
  for (const fn of ['create', 'legal', 'apply', 'result', 'view', 'bot', 'render']) {
    assert.equal(typeof game[fn], 'function', `${fn} must be exported`);
  }
  // Importing the module in node (no DOM) succeeded: no DOM at import time.
});

test('create sets up the standard opening', () => {
  const state = game.create(2);
  assert.equal(state.turn, 0);
  assert.equal(state.board.length, 64);
  assert.equal(state.board.filter((v) => v !== 0).length, 4);
  assert.equal(state.board[idx(3, 3)], 1);
  assert.equal(state.board[idx(4, 4)], 1);
  assert.equal(state.board[idx(3, 4)], 2);
  assert.equal(state.board[idx(4, 3)], 2);
  // Numeric turn field per contract.
  assert.equal(typeof state.turn, 'number');
  // create rejects out-of-range seat counts.
  assert.throws(() => game.create(1));
  assert.throws(() => game.create(3));
});

test('initial legal moves are the four standard opening moves', () => {
  const state = game.create(2);
  const moves = game.legal(state);
  assert.deepEqual([...moves].sort((a, b) => a - b), [20, 29, 34, 43]);
  // Distinct, JSON-serializable numbers.
  assert.equal(new Set(moves).size, moves.length);
  assert.ok(moves.every((m) => Number.isInteger(m) && m >= 0 && m < 64));
  assert.deepEqual(JSON.parse(JSON.stringify(moves)), moves);
});

test('apply places a disc, flips captures, passes the turn, and is immutable', () => {
  const state = game.create(2);
  const before = JSON.stringify(state);
  const next = game.apply(state, 29); // (3,5): flips (3,4) from seat 2 to seat 1
  assert.equal(state.board[idx(3, 5)], 0, 'original state untouched');
  assert.equal(next.board[idx(3, 5)], 1);
  assert.equal(next.board[idx(3, 4)], 1, 'bracketed disc flips');
  assert.equal(next.board[idx(3, 3)], 1);
  assert.equal(next.turn, 1);
  assert.equal(next.lastMove, 29);
  assert.equal(next.moveNumber, state.moveNumber + 1);
  assert.equal(JSON.stringify(state), before, 'apply must not mutate the input state');
  assert.ok(game.legal(next).length > 0);
});

test('apply rejects illegal, stale and malformed moves', () => {
  const state = game.create(2);
  assert.throws(() => game.apply(state, 0), /illegal move/); // occupied
  assert.throws(() => game.apply(state, 26), /illegal move/); // empty but not bracketing
  assert.throws(() => game.apply(state, -1), /board index/);
  assert.throws(() => game.apply(state, 64), /board index/);
  assert.throws(() => game.apply(state, 2.5), /board index/);
  assert.throws(() => game.apply(state, '29'), /board index/);
  assert.throws(() => game.apply(state, null), /board index/);
});

test('forced pass: a blocked player is skipped automatically', () => {
  // Craft a position where the turn player (seat 0) has no legal move but
  // seat 1 does. Such a state is unreachable through apply (it resolves the
  // pass itself), but legal/result must still behave sanely on it.
  // Seat 1 disc isolated in the corner; seat 0 discs on the main diagonal.
  const board = fillBoard(0);
  board[idx(0, 0)] = 2;
  board[idx(1, 1)] = 1;
  board[idx(2, 2)] = 1;
  board[idx(3, 3)] = 1;
  const blocked = makeState({ turn: 0, board });
  // Seat 0 cannot bracket the corner disc from any direction.
  assert.deepEqual(game.legal(blocked), []);
  // Seat 1 can still play (4,4), flipping the diagonal run, so the game is
  // not over.
  assert.equal(game.result(blocked), null);
  // And apply on a state with no legal move for the turn player throws.
  assert.throws(() => game.apply(blocked, 20), /illegal move/);
});

test('forced pass happens in real play and turn never stalls', () => {
  let totalPasses = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const { passes, state } = playGame(seed);
    totalPasses += passes;
    assert.ok(game.result(state), `seed ${seed}: game must finish`);
  }
  assert.ok(totalPasses > 0, 'expected at least one forced pass across seeded games');
});

test('full games from seeded bots are legal, finite and immutable', () => {
  for (let seed = 100; seed < 108; seed++) {
    const rng = mulberry32(seed);
    let state = game.create(2, rng);
    let steps = 0;
    while (game.result(state) === null) {
      const snapshot = JSON.stringify(state);
      const legalMoves = game.legal(state);
      assert.ok(legalMoves.length > 0);
      assert.equal(new Set(legalMoves).size, legalMoves.length, 'legal moves distinct');
      const move = game.bot(state, rng);
      assert.ok(legalMoves.includes(move));
      const next = game.apply(state, move);
      assert.notEqual(next, state);
      assert.equal(JSON.stringify(state), snapshot, 'apply must not mutate');
      // Disc accounting stays consistent.
      const discs = next.board.filter((v) => v !== 0).length;
      const prevDiscs = state.board.filter((v) => v !== 0).length;
      assert.ok(discs >= prevDiscs + 1 && discs <= 64);
      assert.ok(next.board.every((v) => v === 0 || v === 1 || v === 2));
      state = next;
      steps++;
      assert.ok(steps <= 60, 'game must finish within 60 moves');
    }
    const res = game.result(state);
    assert.ok(res && typeof res.summary === 'string');
    assert.ok(Array.isArray(res.winners));
    assert.ok(res.winners.length <= 1 || res.winners.length === 2);
    const scores = [0, 0];
    for (const v of state.board) if (v) scores[v - 1]++;
    assert.equal(scores[0] + scores[1], state.board.filter((v) => v !== 0).length);
    if (res.winners.length === 1) {
      assert.equal(scores[res.winners[0]], Math.max(...scores));
    } else {
      assert.equal(scores[0], scores[1], 'draw winners imply equal scores');
    }
  }
});

test('bot is deterministic for a seeded rng and differs across seeds', () => {
  const run = (seed) => playGame(seed).trace.join(',');
  assert.equal(run(7), run(7));
  assert.notEqual(run(7), run(8));
});

test('bot returns null only when no legal move exists', () => {
  const full = makeState({ turn: 0, board: fillBoard(1) });
  assert.equal(game.bot(full, mulberry32(1)), null);
  const opening = game.create(2);
  const move = game.bot(opening, mulberry32(3));
  assert.ok(game.legal(opening).includes(move));
});

test('bot prefers the corner when available', () => {
  // Seat 0 can take corner (0,0) by flipping (0,1).
  const board = fillBoard(0);
  board[idx(0, 1)] = 2;
  board[idx(0, 2)] = 1;
  // Also offer a far-away alternative move.
  board[idx(7, 5)] = 2;
  board[idx(7, 6)] = 1;
  board[idx(5, 5)] = 0; // seat 0 plays (5,5)? needs bracket: (5,5)->(6,5)? empty. skip.
  const state = makeState({ turn: 0, board });
  const legalMoves = game.legal(state);
  assert.ok(legalMoves.includes(0), 'corner move must be legal here');
  for (let seed = 0; seed < 5; seed++) {
    assert.equal(game.bot(state, mulberry32(seed)), 0, `seed ${seed}: bot should take the corner`);
  }
});

test('result reports draws with an empty winners array', () => {
  // Full board, 32/32 split.
  const board = fillBoard(0);
  for (let i = 0; i < 32; i++) board[i] = 1;
  for (let i = 32; i < 64; i++) board[i] = 2;
  const res = game.result(makeState({ turn: 0, board }));
  assert.ok(res);
  assert.deepEqual(res.winners, []);
  assert.match(res.summary, /Draw/);
  // Non-terminal position returns null.
  assert.equal(game.result(game.create(2)), null);
});

test('view returns safe JSON describing the public position', () => {
  const state = game.create(2);
  const view = game.view(state, 0);
  const json = JSON.stringify(view);
  assert.ok(json);
  const parsed = JSON.parse(json);
  assert.equal(parsed.size, 8);
  assert.equal(parsed.rows.length, 8);
  assert.ok(parsed.rows.every((row) => row.length === 8));
  assert.equal(parsed.turn, 0);
  assert.equal(parsed.seat, 0);
  assert.deepEqual(parsed.scores, [2, 2]);
  assert.equal(parsed.over, false);
  // No functions or hidden state leakage.
  assert.equal(typeof view, 'object');
  assert.ok(Object.values(view).every((v) => v === null || typeof v !== 'function'));
});

// --- Minimal DOM stub so render can be tested without a browser. ---
class FakeNode {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this.textContent = '';
    this.className = '';
    this.parentNode = null;
  }
  get firstChild() {
    return this.children[0] || null;
  }
  setAttribute(key, value) {
    this.attrs[key] = String(value);
  }
  appendChild(child) {
    this.children.push(child);
    child.parentNode = this;
    return child;
  }
  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    return child;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  click() {
    for (const fn of this.listeners.click || []) fn({});
  }
  descendants() {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

function fakeDoc() {
  const doc = {
    head: new FakeNode('head'),
    createElement(tag) {
      return new FakeNode(tag);
    },
  };
  return doc;
}

function fakeRoot() {
  const root = new FakeNode('div');
  root.ownerDocument = fakeDoc();
  return root;
}

test('render builds an accessible board and sends clicked moves', () => {
  const state = game.create(2);
  const moves = game.legal(state);
  const root = fakeRoot();
  const sent = [];
  game.render(root, game.view(state, 0), moves, (move) => sent.push(move));

  const cells = root.descendants().filter((n) => n.className.startsWith('rv-cell'));
  assert.equal(cells.length, 64);
  const buttons = root.descendants().filter((n) => n.tagName === 'button');
  assert.equal(buttons.length, moves.length);
  for (const button of buttons) {
    assert.equal(button.attrs['aria-label'].includes('legal move'), true);
  }
  // Clicking the button for move 29 sends 29.
  const cellFor29 = cells[29];
  assert.equal(cellFor29.tagName, 'button');
  cellFor29.click();
  assert.deepEqual(sent, [29]);
  // Non-legal cells are not interactive.
  assert.equal(cells[0].tagName, 'div');
  assert.equal(cells[0].listeners.click, undefined);
});

test('render with no legal moves (spectator) shows no buttons', () => {
  const state = game.create(2);
  const view = game.view(state, 0);
  const root = fakeRoot();
  let called = false;
  game.render(root, view, [], () => { called = true; });
  const buttons = root.descendants().filter((n) => n.tagName === 'button');
  assert.equal(buttons.length, 0);
  assert.equal(called, false);
  // Rerender clears the previous board.
  game.render(root, view, [], () => {});
  assert.equal(root.descendants().filter((n) => n.className.startsWith('rv-cell')).length, 64);
});