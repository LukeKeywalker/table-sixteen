// Tests for the mancala (Kalah) game module. Run with:
//   node --test tests/mancala.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const game = await import(path.join(here, '..', 'public', 'games', 'mancala.mjs'));

const { id, name, min, max, create, legal, apply, result, view, bot, render, rules } = game;

// --- helpers ---------------------------------------------------------------

// Deterministic RNG (mulberry32) so bot tests are reproducible.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function snapshot(state) {
  return JSON.parse(JSON.stringify(state));
}

function totalSeeds(pits) {
  return pits.reduce((a, b) => a + b, 0);
}

// Play a full bot-vs-bot game with a seeded rng; returns the move log.
function playSeededGame(seed, maxMoves = 200) {
  const rng = mulberry32(seed);
  let state = create(2, rng);
  const log = [];
  let guard = 0;
  while (result(state) === null) {
    assert.ok(guard++ < maxMoves, `game did not finish within ${maxMoves} moves (seed ${seed})`);
    const seat = state.turn;
    const legalMoves = legal(state);
    assert.ok(legalMoves.length > 0, 'active seat must have a legal move');
    const move = bot(state, rng);
    assert.ok(legalMoves.includes(move), `bot move ${move} must be legal`);
    const before = snapshot(state);
    const next = apply(state, move);
    assert.deepEqual(state, before, 'apply must not mutate the input state');
    assert.equal(totalSeeds(next.pits), 48, 'seed count must be conserved');
    log.push(move);
    state = next;
  }
  return { state, log };
}

// --- module contract -------------------------------------------------------

test('exports the shared contract surface', () => {
  assert.equal(id, 'mancala');
  assert.equal(typeof name, 'string');
  assert.equal(min, 2);
  assert.equal(max, 2);
  for (const fn of [create, legal, apply, result, view, bot, render]) {
    assert.equal(typeof fn, 'function', `${fn.name} must be a function`);
  }
  assert.equal(typeof rules, 'string');
  assert.ok(rules.length > 40, 'inline rules should be provided');
});

test('no DOM is touched at import time', () => {
  // If render had run DOM code on import, this file would not have loaded.
  assert.equal(typeof globalThis.document, 'undefined');
});

// --- setup and legality -----------------------------------------------------

test('create builds the standard 6x4 Kalah board', () => {
  const state = create(2);
  assert.equal(state.pits.length, 14);
  assert.equal(state.turn, 0);
  assert.equal(state.over, false);
  assert.equal(totalSeeds(state.pits), 48);
  for (let i = 0; i < 6; i++) {
    assert.equal(state.pits[i], 4, `pit ${i} starts with 4 seeds`);
    assert.equal(state.pits[i + 7], 4, `pit ${i + 7} starts with 4 seeds`);
  }
  assert.equal(state.pits[6], 0, 'stores start empty');
  assert.equal(state.pits[13], 0);
});

test('legal returns distinct moves for the current player only', () => {
  const state = create(2);
  assert.deepEqual(legal(state), [0, 1, 2, 3, 4, 5]);
  const next = apply(state, 0); // 4 seeds -> pits 1..4, turn flips
  assert.equal(next.turn, 1);
  assert.deepEqual(legal(next), [7, 8, 9, 10, 11, 12]);
  // Empty pits are never legal.
  const empty = create(2);
  empty.pits[3] = 0;
  assert.ok(!legal(empty).includes(3));
  // Finished games have no moves.
  const done = { pits: [0, 0, 0, 0, 0, 0, 24, 0, 0, 0, 0, 0, 0, 24], turn: 0, over: true, last: null };
  assert.deepEqual(legal(done), []);
});

// --- sowing -----------------------------------------------------------------

test('sowing moves seeds counter-clockwise and flips the turn', () => {
  const state = create(2);
  const next = apply(state, 0); // 4 seeds from pit 0 -> pits 1,2,3,4
  assert.equal(next.pits[0], 0);
  assert.equal(next.pits[1], 5);
  assert.equal(next.pits[2], 5);
  assert.equal(next.pits[3], 5);
  assert.equal(next.pits[4], 5);
  assert.equal(next.pits[5], 4);
  assert.equal(next.pits[6], 0, 'store untouched on a short sow');
  assert.equal(next.turn, 1);
  assert.equal(next.last.extra, false);
});

test('sowing skips the opponent store and feeds your own', () => {
  // Seat 0 with 10 seeds in pit 5: 6(store),7,8,9,10,11,12,13(skip),0,1,2
  const state = create(2);
  state.pits[5] = 10;
  state.pits[0] = 0; state.pits[1] = 0;
  const next = apply(state, 5);
  assert.equal(next.pits[6], 1, 'own store receives a seed');
  assert.equal(next.pits[13], 0, 'opponent store is skipped');
  assert.equal(next.pits[7], 5);
  assert.equal(next.pits[12], 5);
  assert.equal(next.pits[0], 1, 'sow continues into own pits after the skip');
  assert.equal(next.pits[1], 1);
  assert.equal(next.pits[2], 5);
  assert.equal(next.last.cursor, 2);
  assert.equal(next.turn, 1);
});

test('last seed in own store grants a bonus turn', () => {
  const state = create(2);
  state.pits[5] = 1; // single seed lands exactly in store 6
  const next = apply(state, 5);
  assert.equal(next.pits[6], 1);
  assert.equal(next.turn, 0, 'same player moves again');
  assert.equal(next.last.store, true);
  assert.equal(next.last.extra, true);
});

// --- captures ---------------------------------------------------------------

test('landing in an empty own pit captures the mirror pile', () => {
  // Seat 0, pit 4 empty, pit 3 has 1 seed, mirror of 4 is pit 8 (3 seeds).
  const state = create(2);
  state.pits = [4, 4, 0, 1, 0, 4, 0, 4, 3, 4, 4, 4, 4, 0];
  const next = apply(state, 3); // seed -> pit 4 (empty), mirror pit 8 has 3
  assert.equal(next.pits[4], 0, 'captured pile leaves the pit');
  assert.equal(next.pits[8], 0, 'mirror pile is taken');
  assert.equal(next.pits[6], 4, 'store gains 1 + 3 seeds');
  assert.equal(next.last.capture, true);
  assert.equal(next.turn, 1, 'capture alone does not grant a bonus turn');
});

test('no capture when the mirror pit is empty', () => {
  const state = create(2);
  state.pits = [4, 4, 0, 1, 0, 4, 0, 4, 0, 4, 4, 4, 4, 0]; // mirror of 4 is 8 (empty)
  const next = apply(state, 3);
  assert.equal(next.pits[4], 1, 'seed stays in the pit');
  assert.equal(next.last.capture, false);
  assert.equal(next.turn, 1);
});

test('no capture when landing on the opponent side', () => {
  const state = create(2);
  state.pits[7] = 0; // empty pit on the opponent side
  const next = apply(state, 3); // 4 seeds -> 4,5,6(store),7 (last seed lands there)
  assert.equal(next.pits[6], 1);
  assert.equal(next.pits[7], 1, 'opponent-side empty pit is not captured');
  assert.equal(next.last.capture, false);
});

// --- invalid moves ----------------------------------------------------------

test('apply rejects invalid moves', () => {
  const state = create(2);
  const bad = [-1, 6, 7, 13, 14, 1.5, '2', null, undefined];
  for (const move of bad) {
    assert.throws(() => apply(state, move), undefined, `move ${String(move)} must be rejected`);
  }
  // Empty pit.
  const empty = create(2);
  empty.pits[2] = 0;
  assert.throws(() => apply(empty, 2), /empty/i);
  // Opponent pit on our turn.
  assert.throws(() => apply(state, 9), /your own pits/i);
});

test('apply rejects moves on a finished game', () => {
  const done = { pits: [0, 0, 0, 0, 0, 0, 24, 0, 0, 0, 0, 0, 0, 24], turn: 0, over: true, last: null };
  assert.throws(() => apply(done, 0), /finished/i);
});

test('apply never mutates the input state', () => {
  const state = create(2);
  const before = snapshot(state);
  apply(state, 0);
  assert.deepEqual(state, before);
});

// --- terminal state and scoring ---------------------------------------------

test('game ends when one side empties and remaining seeds are swept', () => {
  // Seat 0 to move; pit 5 has 1 seed, seat 1 still has seeds in its pits.
  // 1 + 10 + (12+13) + 12 = 48 seeds total.
  const state = create(2);
  state.pits = [0, 0, 0, 0, 0, 1, 10, 12, 13, 0, 0, 0, 0, 12];
  const next = apply(state, 5); // seed -> store, side 0 now empty
  assert.equal(next.over, true);
  assert.equal(next.pits[6], 11, 'own store holds 10 + the sown seed');
  assert.equal(next.pits[13], 37, 'opponent leftovers swept (12 + 12 + 13)');
  assert.equal(totalSeeds(next.pits.slice(0, 6)), 0);
  assert.equal(totalSeeds(next.pits.slice(7, 13)), 0);
  assert.equal(totalSeeds(next.pits), 48);
});

test('result is null while the game is live', () => {
  assert.equal(result(create(2)), null);
  assert.equal(result(apply(create(2), 0)), null);
});

test('result scores a finished game', () => {
  const done = { pits: [0, 0, 0, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 22], turn: 0, over: true, last: null };
  const res = result(done);
  assert.deepEqual(res.winners, [0]);
  assert.match(res.summary, /26/);
});

test('result reports a draw with an empty winners array', () => {
  const done = { pits: [0, 0, 0, 0, 0, 0, 24, 0, 0, 0, 0, 0, 0, 24], turn: 0, over: true, last: null };
  const res = result(done);
  assert.deepEqual(res.winners, []);
  assert.match(res.summary, /draw/i);
});

test('result also works on un-swept finished pits', () => {
  // Side 0 empty but seeds not yet swept: result must still finish the game.
  const state = { pits: [0, 0, 0, 0, 0, 0, 20, 3, 0, 0, 0, 0, 0, 25], turn: 0, over: false, last: null };
  const res = result(state);
  assert.ok(res, 'finished position must produce a result');
  assert.deepEqual(res.winners, [1], '25+3 beats 20');
});

// --- views ------------------------------------------------------------------

test('view is safe JSON and oriented per seat', () => {
  const state = create(2);
  const v0 = view(state, 0);
  const v1 = view(state, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(v0)), v0);
  assert.equal(v0.seat, 0);
  assert.equal(v0.yourTurn, true);
  assert.equal(v1.yourTurn, false, 'seat 1 is not active on turn 0');
  assert.deepEqual(v0.yourPits, [4, 4, 4, 4, 4, 4]);
  assert.deepEqual(v1.yourPits, [4, 4, 4, 4, 4, 4]);
  assert.equal(v0.yourStore, 0);
  assert.equal(v1.oppStore, 0);
  // Views are plain data: serializable and free of live state references.
  assert.equal(typeof v0.last, 'object');
  assert.ok(v0.last === null);
});

test('view marks the game over state', () => {
  const done = { pits: [0, 0, 0, 0, 0, 0, 24, 0, 0, 0, 0, 0, 0, 24], turn: 0, over: true, last: null };
  const v = view(done, 0);
  assert.equal(v.over, true);
  assert.equal(v.yourTurn, false);
});

// --- bot --------------------------------------------------------------------

test('bot always returns a legal move', () => {
  const rng = mulberry32(7);
  let state = create(2, rng);
  let guard = 0;
  while (result(state) === null && guard++ < 200) {
    const move = bot(state, rng);
    assert.ok(legal(state).includes(move));
    state = apply(state, move);
  }
});

test('bot is deterministic for a given rng seed', () => {
  const a = playSeededGame(123).log;
  const b = playSeededGame(123).log;
  assert.deepEqual(a, b);
});

test('seeded bot games all finish with conserved seeds', () => {
  for (const seed of [1, 2, 3, 42, 999]) {
    const { state, log } = playSeededGame(seed);
    assert.ok(result(state), `game ${seed} must finish`);
    assert.ok(log.length > 0);
    assert.equal(totalSeeds(state.pits), 48);
    const res = result(state);
    const total = state.pits[6] + state.pits[13];
    assert.equal(total, 48);
    if (res.winners.length === 1) {
      assert.ok(state.pits[6] !== state.pits[13], 'a winner implies unequal stores');
    }
  }
});

test('bot prefers an available capture', () => {
  // Seat 0: pit 3 has one seed, pit 4 empty, mirror pit 8 has 5 seeds.
  // Only move 3 lands on the empty pit 4 (moves 0-2 and 5 land elsewhere),
  // so the capture is the unique top-scoring move.
  const state = create(2);
  state.pits = [3, 4, 3, 1, 0, 4, 0, 4, 5, 4, 4, 4, 4, 0];
  const move = bot(state, mulberry32(5));
  assert.equal(move, 3, 'bot should take the capture');
});

test('bot takes a bonus turn when available', () => {
  // Seat 0: pit 5 (1 seed) lands in the store for a bonus turn;
  // pit 0 (2 seeds) lands on empty pit 2 whose mirror is empty (no capture).
  const state = create(2);
  state.pits = [2, 0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1, 1, 0];
  const move = bot(state, mulberry32(11));
  assert.equal(move, 5);
});

test('bot throws when there is no legal move', () => {
  const done = { pits: [0, 0, 0, 0, 0, 0, 24, 0, 0, 0, 0, 0, 0, 24], turn: 0, over: true, last: null };
  assert.throws(() => bot(done), /no legal moves/i);
});

// --- render -----------------------------------------------------------------

// Minimal fake DOM so render can be exercised without a browser.
function makeFakeDom() {
  const createElement = (tag) => {
    const el = {
      tagName: tag,
      children: [],
      attributes: {},
      listeners: {},
      style: {},
      className: '',
      textContent: '',
      disabled: false,
      type: '',
      id: '',
      appendChild(child) { this.children.push(child); return child; },
      removeChild(child) {
        this.children = this.children.filter((c) => c !== child);
        return child;
      },
      replaceChildren() { this.children = []; },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      dispatch(type) { for (const fn of this.listeners[type] || []) fn({ type }); },
      // depth-first search helper for assertions
      findAll(pred) {
        const out = [];
        const visit = (node) => {
          for (const child of node.children) {
            if (pred(child)) out.push(child);
            visit(child);
          }
        };
        visit(this);
        return out;
      },
      get firstChild() { return this.children[0] || null; },
    };
    return el;
  };
  const head = createElement('head');
  const document = {
    createElement,
    head,
    getElementById(id) {
      return head.findAll((el) => el.id === id)[0] || null;
    },
  };
  return { document, createElement };
}

test('render builds a board with accessible, wired pit buttons', () => {
  const { document, createElement } = makeFakeDom();
  globalThis.document = document;
  try {
    const state = create(2);
    const v = view(state, 0);
    const moves = legal(state);
    const root = createElement('div');
    const sent = [];
    render(root, v, moves, (move) => sent.push(move));

    const pits = root.findAll((el) => el.className.includes('mnc-pit'));
    assert.equal(pits.length, 12, '12 pit cells are rendered');
    const playable = pits.filter((el) => el.className.includes('mnc-playable'));
    assert.equal(playable.length, 6, 'all six non-empty pits are playable on turn 0');
    for (const btn of playable) {
      assert.ok(btn.attributes['aria-label'], 'pit buttons carry an aria-label');
      assert.equal(btn.disabled, false);
    }
    // Clicking a playable pit sends its absolute index.
    const first = playable[0];
    first.dispatch('click');
    assert.deepEqual(sent, [0]);
  } finally {
    delete globalThis.document;
  }
});

test('render disables pits for the inactive seat and empty pits', () => {
  const { document, createElement } = makeFakeDom();
  globalThis.document = document;
  try {
    const state = create(2);
    state.pits[1] = 0;
    const v = view(state, 1); // seat 1 is NOT active on turn 0
    const root = createElement('div');
    const sent = [];
    render(root, v, legal(state), (move) => sent.push(move));
    const playable = root.findAll((el) => el.className.includes('mnc-playable'));
    assert.equal(playable.length, 0, 'inactive seat gets no playable pits');
    const statuses = root.findAll((el) => el.className === 'mnc-status');
    assert.equal(statuses.length, 1);
    assert.match(statuses[0].textContent, /Waiting/);
    assert.equal(sent.length, 0);
  } finally {
    delete globalThis.document;
  }
});

test('render maps seat-1 moves to absolute indices 7..12', () => {
  const { document, createElement } = makeFakeDom();
  globalThis.document = document;
  try {
    let state = create(2);
    state = apply(state, 0); // now seat 1 to move
    const v = view(state, 1);
    const root = createElement('div');
    const sent = [];
    render(root, v, legal(state), (move) => sent.push(move));
    const playable = root.findAll((el) => el.className.includes('mnc-playable'));
    assert.equal(playable.length, 6);
    playable[2].dispatch('click'); // "Your pit 3" for seat 1
    assert.deepEqual(sent, [9]);
  } finally {
    delete globalThis.document;
  }
});

test('render injects namespaced styles only once', () => {
  const { document } = makeFakeDom();
  globalThis.document = document;
  try {
    const root = { appendChild() {}, replaceChildren() {} };
    render(root, view(create(2), 0), [], () => {});
    render(root, view(create(2), 0), [], () => {});
    const styles = document.head.children.filter((el) => el.tagName === 'style');
    assert.equal(styles.length, 1, 'style tag is injected once');
    assert.match(styles[0].textContent, /\.mnc-/);
  } finally {
    delete globalThis.document;
  }
});

test('render throws without a usable root', () => {
  assert.throws(() => render(null, view(create(2), 0), [], () => {}), /root element/);
});