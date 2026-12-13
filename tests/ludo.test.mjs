// Tests for the ludo game module. Run with:
//   node --test tests/ludo.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const game = await import(path.join(here, '..', 'public', 'games', 'ludo.mjs'));

const {
  id, name, min, max, create, legal, apply, result, view, bot, render, rules,
  rollFor, absSquare, safeSquares, TRACK_LEN, HOME, YARD,
} = game;

// --- helpers ---------------------------------------------------------------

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

function deepFreeze(obj) {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj);
    for (const v of Object.values(obj)) deepFreeze(v);
  }
  return obj;
}

// Find the smallest seed whose first roll is `dice`.
function seedWithDice(dice) {
  for (let seed = 0; seed < 100000; seed += 1) {
    if (rollFor(seed).dice === dice) return seed;
  }
  throw new Error('no seed found for dice ' + dice);
}

// Build a state where the current seat is mid-move with a fixed dice value.
function movePhase(n, dice, pawns) {
  const state = create(n, mulberry32(1));
  state.phase = 'move';
  state.dice = dice;
  if (pawns) state.pawns = pawns;
  return state;
}

const allYard = (n) => Array.from({ length: n }, () => [YARD, YARD, YARD, YARD]);

// Play a full bot-vs-bot game; returns { state, log }.
function playSeededGame(n, seed, cap = 8000) {
  const rng = mulberry32(seed);
  let state = create(n, rng);
  const log = [];
  let steps = 0;
  while (result(state) === null) {
    assert.ok(steps++ < cap, `game did not finish within ${cap} actions (n=${n} seed=${seed})`);
    const legalMoves = legal(state);
    assert.ok(legalMoves.length > 0, 'active seat must have a legal move');
    const keys = legalMoves.map((m) => JSON.stringify(m));
    assert.equal(new Set(keys).size, keys.length, 'legal moves must be distinct');
    const move = bot(state, mulberry32(seed * 1000 + steps));
    assert.ok(keys.includes(JSON.stringify(move)), `bot move must be legal: ${JSON.stringify(move)}`);
    const before = snapshot(state);
    const frozen = deepFreeze(structuredClone(state));
    const next = apply(frozen, move);
    assert.notEqual(next, frozen, 'apply must return a new state');
    assert.deepEqual(state, before, 'apply must not mutate the input state');
    log.push(move);
    state = next;
  }
  return { state, log };
}

// --- module contract -------------------------------------------------------

test('exports the shared contract surface', () => {
  assert.equal(id, 'ludo');
  assert.equal(typeof name, 'string');
  assert.equal(min, 2);
  assert.equal(max, 4);
  for (const fn of [create, legal, apply, result, view, bot, render]) {
    assert.equal(typeof fn, 'function', `${fn.name} must be a function`);
  }
  assert.equal(typeof rules, 'string');
  assert.ok(rules.length > 80, 'inline rules should be provided');
});

test('no DOM is touched at import time', () => {
  assert.equal(typeof globalThis.document, 'undefined');
});

// --- setup -------------------------------------------------------------------

test('create builds the standard yard setup', () => {
  const state = create(2);
  assert.equal(state.turn, 0);
  assert.equal(state.phase, 'roll');
  assert.equal(state.dice, null);
  assert.deepEqual(state.pawns, allYard(2));
  assert.equal(state.over, false);
  assert.equal(state.winner, null);
  assert.ok(Number.isInteger(state.rngSeed));
});

test('create supports 2-4 players and rejects bad counts', () => {
  for (const n of [2, 3, 4]) {
    assert.equal(create(n).pawns.length, n);
  }
  assert.throws(() => create(1), /players/);
  assert.throws(() => create(5), /players/);
  assert.throws(() => create(2.5), /players/);
});

test('create is deterministic for a seeded rng and varies with it', () => {
  const a = create(2, mulberry32(9));
  const b = create(2, mulberry32(9));
  assert.deepEqual(a, b);
  const c = create(2, mulberry32(10));
  assert.notEqual(a.rngSeed, c.rngSeed);
});

test('geometry: 52 track squares, safe squares, abs mapping', () => {
  assert.equal(TRACK_LEN, 52);
  assert.equal(game.TRACK_CELLS.length, 52);
  assert.equal(new Set(game.TRACK_CELLS.map((c) => c.join(','))).size, 52, 'track cells distinct');
  const safe = safeSquares();
  assert.equal(safe.size, 8);
  assert.ok(safe.has(0) && safe.has(13) && safe.has(26) && safe.has(39), 'start squares safe');
  assert.ok(safe.has(8) && safe.has(21) && safe.has(34) && safe.has(47), 'star squares safe');
  assert.equal(absSquare(0, 0), 0);
  assert.equal(absSquare(1, 0), 13);
  assert.equal(absSquare(2, 38), (26 + 38) % 52);
  assert.equal(absSquare(0, 51), null, 'home path is off the shared track');
});

// --- legality ------------------------------------------------------------------

test('legal returns the single roll move during the roll phase', () => {
  const state = create(3);
  assert.deepEqual(legal(state), [{ act: 'roll' }]);
});

test('legal returns distinct pawn moves during the move phase', () => {
  // All in yard with a 6: every pawn can enter.
  const state = movePhase(2, 6);
  assert.deepEqual(legal(state), [0, 1, 2, 3].map((pawn) => ({ act: 'move', pawn })));
  // Mixed board: only pawns that can use the roll.
  const s = movePhase(2, 4, [[YARD, 10, 54, HOME], allYard(2)[1]]);
  assert.deepEqual(legal(s), [{ act: 'move', pawn: 1 }], 'only rel 10 can use a 4');
});

test('legal is empty once the game is over', () => {
  const done = create(2);
  done.over = true;
  done.winner = 0;
  assert.deepEqual(legal(done), []);
});

// --- dice ----------------------------------------------------------------------

test('dice are deterministic from the state seed and advance it', () => {
  const state = create(2, mulberry32(3));
  const first = rollFor(state.rngSeed);
  const next = apply(state, { act: 'roll' });
  assert.equal(next.last.dice, first.dice);
  assert.equal(next.rngSeed, first.seed);
  assert.notEqual(next.rngSeed, state.rngSeed);
  // Same seed again -> same dice (replayability).
  const again = apply({ ...state }, { act: 'roll' });
  assert.equal(again.last.dice, first.dice);
});

test('dice values stay within 1..6 across many seeds', () => {
  for (let seed = 0; seed < 500; seed += 1) {
    const { dice } = rollFor(seed * 2654435761 % 4294967296);
    assert.ok(Number.isInteger(dice) && dice >= 1 && dice <= 6);
  }
});

// --- rolls: entry, pass, bonus, forfeit -----------------------------------------

test('a non-6 with everything in the yard passes the turn', () => {
  const seed = seedWithDice(3);
  const state = create(2, mulberry32(1));
  state.rngSeed = seed;
  const next = apply(state, { act: 'roll' });
  assert.equal(next.last.type, 'pass');
  assert.equal(next.last.dice, 3);
  assert.equal(next.turn, 1);
  assert.equal(next.phase, 'roll');
  assert.equal(next.dice, null);
});

test('an exact 6 enters a pawn onto the start square', () => {
  const seed = seedWithDice(6);
  const state = create(2, mulberry32(1));
  state.rngSeed = seed;
  const rolled = apply(state, { act: 'roll' });
  assert.equal(rolled.last.dice, 6);
  assert.equal(rolled.phase, 'move');
  const moved = apply(rolled, { act: 'move', pawn: 2 });
  assert.equal(moved.pawns[0][2], 0, 'pawn enters at rel 0');
  assert.equal(absSquare(0, 0), 0, 'seat 0 start square');
  assert.equal(moved.turn, 0, 'a 6 grants a bonus roll');
  assert.equal(moved.phase, 'roll');
  assert.equal(moved.sixStreak, 1);
});

test('a 6 grants a bonus roll after moving on the track', () => {
  const state = movePhase(2, 6, [[5, YARD, YARD, YARD], allYard(2)[1]]);
  const next = apply(state, { act: 'move', pawn: 0 });
  assert.equal(next.pawns[0][0], 11);
  assert.equal(next.turn, 0, 'same player rolls again');
  assert.equal(next.phase, 'roll');
  assert.equal(next.dice, null);
});

test('three 6s in a row forfeits the turn', () => {
  const seed = seedWithDice(6);
  const state = create(2, mulberry32(1));
  state.rngSeed = seed;
  state.sixStreak = 2;
  const next = apply(state, { act: 'roll' });
  assert.equal(next.last.type, 'forfeit');
  assert.equal(next.last.dice, 6);
  assert.equal(next.turn, 1, 'turn passes after the third 6');
  assert.equal(next.sixStreak, 0);
});

test('the streak resets when a turn ends', () => {
  // Seat 0 rolls a 6 (streak 1), moves, seat 1 takes over: streak must not
  // carry across players.
  const seed = seedWithDice(6);
  const state = create(2, mulberry32(1));
  state.rngSeed = seed;
  let s = apply(state, { act: 'roll' });
  assert.equal(s.sixStreak, 1);
  s = apply(s, { act: 'move', pawn: 0 });
  assert.equal(s.turn, 0, 'bonus roll');
  // Burn the bonus roll with a non-6 so the turn passes.
  const nonSix = seedWithDice(2);
  s.rngSeed = nonSix;
  s = apply(s, { act: 'roll' });
  assert.equal(s.sixStreak, 0);
  s = apply(s, { act: 'move', pawn: 0 }); // rel 0 -> 2, no bonus
  assert.equal(s.turn, 1);
  assert.equal(s.sixStreak, 0, 'streak reset at turn change');
});

// --- movement, exact entry, captures ----------------------------------------------

test('exact home entry: overshooting rolls cannot move a pawn', () => {
  const tooFar = movePhase(2, 5, [[54, YARD, YARD, YARD], allYard(2)[1]]);
  assert.deepEqual(legal(tooFar), [], '54 + 5 overshoots home');
  const exact = movePhase(2, 2, [[54, YARD, YARD, YARD], allYard(2)[1]]);
  assert.deepEqual(legal(exact), [{ act: 'move', pawn: 0 }]);
  const done = apply(exact, { act: 'move', pawn: 0 });
  assert.equal(done.pawns[0][0], HOME);
  assert.equal(done.last.won, false, 'one pawn home is not a win');
});

test('a pawn already home never moves again', () => {
  const state = movePhase(2, 1, [[HOME, 10, YARD, YARD], allYard(2)[1]]);
  assert.deepEqual(legal(state), [{ act: 'move', pawn: 1 }]);
});

test('home path squares are private and safe', () => {
  // Seat 0 pawn at rel 48 + 4 lands on rel 52 (first home path square).
  // Seat 1 has a pawn sitting on the corresponding shared square; it must
  // not be captured because the destination is off the shared track.
  const state = movePhase(2, 4, [[48, YARD, YARD, YARD], [4, YARD, YARD, YARD]]);
  const next = apply(state, { act: 'move', pawn: 0 });
  assert.equal(next.pawns[0][0], 52);
  assert.equal(next.pawns[1][0], 4, 'no capture on the home path');
  assert.equal(next.last.captured.length, 0);
});

test('landing on an opponent sends it back to the yard and grants a bonus', () => {
  // Seat 0 pawn rel 10 + 6 -> abs 16. Seat 1 pawn rel 3 sits on abs 16.
  const state = movePhase(2, 6, [[10, YARD, YARD, YARD], [3, YARD, YARD, YARD]]);
  const next = apply(state, { act: 'move', pawn: 0 });
  assert.equal(next.pawns[0][0], 16);
  assert.equal(next.pawns[1][0], YARD, 'captured pawn returns to the yard');
  assert.deepEqual(next.last.captured, [{ seat: 1, pawn: 0, from: 3 }]);
  assert.equal(next.turn, 0, 'a capture grants a bonus roll');
  assert.equal(next.phase, 'roll');
});

test('captures happen on start squares too only when unsafe', () => {
  // Seat 1's start square (abs 13) is safe: seat 0 landing there cannot capture.
  const state = movePhase(2, 6, [[7, YARD, YARD, YARD], [0, YARD, YARD, YARD]]);
  const next = apply(state, { act: 'move', pawn: 0 });
  assert.equal(next.pawns[0][0], 13);
  assert.equal(next.pawns[1][0], 0, 'start square is safe');
  // Seat 1's star square (abs 21 = seat1 rel 8) is safe as well.
  const s2 = movePhase(2, 6, [[15, YARD, YARD, YARD], [8, YARD, YARD, YARD]]);
  const n2 = apply(s2, { act: 'move', pawn: 0 });
  assert.equal(n2.pawns[0][0], 21);
  assert.equal(n2.pawns[1][0], 8, 'star square is safe');
});

test('all opponents on a captured square are sent home to the yard', () => {
  // Stack two seat-1 pawns on abs 16 (rel 3); seat 0 captures both.
  const state = movePhase(2, 6, [[10, YARD, YARD, YARD], [3, 3, YARD, YARD]]);
  const next = apply(state, { act: 'move', pawn: 0 });
  assert.equal(next.pawns[1][0], YARD);
  assert.equal(next.pawns[1][1], YARD);
  assert.equal(next.last.captured.length, 2);
});

test('own pawns may stack without blocking', () => {
  const state = movePhase(2, 3, [[7, 7, YARD, YARD], allYard(2)[1]]);
  const next = apply(state, { act: 'move', pawn: 0 });
  assert.equal(next.pawns[0][0], 10);
  assert.equal(next.pawns[0][1], 7);
});

test('the first player to bring all four pawns home wins', () => {
  const state = movePhase(2, 1, [[HOME, HOME, HOME, 55], allYard(2)[1]]);
  const next = apply(state, { act: 'move', pawn: 3 });
  assert.equal(next.over, true);
  assert.equal(next.winner, 0);
  const res = result(next);
  assert.deepEqual(res.winners, [0]);
  assert.match(res.summary, /Player 1/);
  assert.throws(() => apply(next, { act: 'roll' }), /finished/i);
  assert.deepEqual(legal(next), []);
});

// --- invalid moves ---------------------------------------------------------------

test('apply rejects malformed and out-of-phase moves', () => {
  const state = create(2);
  for (const bad of [null, undefined, 4, 'roll', { act: 'jump' }, { act: 'move' },
    { act: 'move', pawn: 4 }, { act: 'move', pawn: -1 }, { act: 'move', pawn: 1.5 }]) {
    assert.throws(() => apply(state, bad), undefined, `move ${JSON.stringify(bad)} must be rejected`);
  }
  // Rolling while the move phase is active (after a 6).
  const sixSeed = seedWithDice(6);
  const pre = create(2, mulberry32(1));
  pre.rngSeed = sixSeed;
  const midMove = apply(pre, { act: 'roll' });
  assert.equal(midMove.phase, 'move');
  assert.throws(() => apply(midMove, { act: 'roll' }), /choose a pawn/i);
  // Moving before rolling.
  assert.throws(() => apply(create(2), { act: 'move', pawn: 0 }), /roll/i);
  // Moving a pawn the dice cannot move.
  const stuck = movePhase(2, 4, [[YARD, 10, 54, HOME], allYard(2)[1]]);
  assert.throws(() => apply(stuck, { act: 'move', pawn: 0 }), /cannot move/i);
  assert.throws(() => apply(stuck, { act: 'move', pawn: 2 }), /cannot move/i); // 54+4 overshoots
  assert.throws(() => apply(stuck, { act: 'move', pawn: 3 }), /cannot move/i); // already home
});

test('apply never mutates the input state', () => {
  const state = create(2);
  const before = snapshot(state);
  apply(state, { act: 'roll' });
  assert.deepEqual(state, before);
  const s2 = movePhase(2, 6);
  const b2 = snapshot(s2);
  apply(s2, { act: 'move', pawn: 0 });
  assert.deepEqual(s2, b2);
});

// --- result ------------------------------------------------------------------------

test('result is null while the game is live', () => {
  assert.equal(result(create(2)), null);
  assert.equal(result(apply(create(2), { act: 'roll' })), null);
});

test('result detects a finished seat even without the over flag', () => {
  const state = create(2);
  state.pawns[1] = [HOME, HOME, HOME, HOME];
  const res = result(state);
  assert.deepEqual(res.winners, [1]);
});

// --- views ---------------------------------------------------------------------------

test('view is safe JSON, seat-scoped and deterministic', () => {
  const state = create(3, mulberry32(42));
  const v0 = view(state, 0);
  const v1 = view(state, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(v0)), v0);
  assert.equal(v0.seat, 0);
  assert.equal(v0.yourTurn, true);
  assert.equal(v1.yourTurn, false);
  assert.equal(v0.players, 3);
  assert.deepEqual(v0.pawns, state.pawns);
  assert.notEqual(v0.pawns, state.pawns, 'view must not alias live state');
  assert.ok(!/token/i.test(JSON.stringify(v0)));
  assert.equal(JSON.stringify(view(state, 0)), JSON.stringify(v0));
  // Out-of-range seats fall back to seat 0 without throwing.
  assert.equal(view(state, 9).seat, 0);
});

test('view carries the current dice and last event', () => {
  const state = movePhase(2, 5);
  state.last = { type: 'roll', seat: 0, dice: 5 };
  const v = view(state, 1);
  assert.equal(v.dice, 5);
  assert.equal(v.yourTurn, false);
  assert.deepEqual(v.last, { type: 'roll', seat: 0, dice: 5 });
});

// --- bot ------------------------------------------------------------------------------

test('bot always returns a legal move and is deterministic', () => {
  const a = playSeededGame(2, 123).log;
  const b = playSeededGame(2, 123).log;
  assert.deepEqual(a, b);
  assert.ok(a.length > 0);
});

test('seeded bot games finish for every seat count (QA-style, 2 players, cap 3000)', () => {
  for (const seed of [1, 7]) {
    const { state, log } = playSeededGame(2, seed, 3000);
    const res = result(state);
    assert.ok(res, `seed ${seed} must finish`);
    assert.equal(res.winners.length, 1);
    assert.ok(log.length > 0);
  }
});

test('seeded bot games finish for 3 and 4 players', () => {
  for (const n of [3, 4]) {
    for (const seed of [5, 11]) {
      const { state } = playSeededGame(n, seed, 8000);
      assert.ok(result(state), `n=${n} seed=${seed} must finish`);
    }
  }
});

test('bot takes an available capture over plain progress', () => {
  // Pawn 0 (rel 10 + 6 -> abs 16) captures seat 1's pawn on abs 16.
  // Pawn 1 (rel 20 + 6 -> abs 26) is safe but only earns progress.
  const state = movePhase(2, 6, [[10, 20, YARD, YARD], [3, YARD, YARD, YARD]]);
  const move = bot(state, mulberry32(5));
  assert.deepEqual(move, { act: 'move', pawn: 0 });
});

test('bot finishes a pawn when it can', () => {
  // Pawn 0 at rel 55 with a 1 lands home (+220); pawn 1 only crawls forward.
  const state = movePhase(2, 1, [[55, 9, YARD, YARD], allYard(2)[1]]);
  const move = bot(state, mulberry32(2));
  assert.deepEqual(move, { act: 'move', pawn: 0 });
});

test('bot plays the only legal roll move', () => {
  const state = create(4);
  assert.deepEqual(bot(state, mulberry32(1)), { act: 'roll' });
});

test('bot throws when there is no legal move', () => {
  const done = create(2);
  done.over = true;
  assert.throws(() => bot(done), /no legal moves/i);
});

// --- render ---------------------------------------------------------------------------

// Minimal fake DOM so render can be exercised without a browser.
function makeFakeDom() {
  const withClassList = (el) => {
    el.classList = {
      add(...cs) {
        const have = new Set(el.className.split(/\s+/).filter(Boolean));
        for (const c of cs) have.add(c);
        el.className = [...have].join(' ');
      },
      contains(c) { return el.className.split(/\s+/).includes(c); },
    };
    return el;
  };
  const createElement = (tag) => {
    const node = withClassList({
      tagName: tag,
      children: [],
      attributes: {},
      listeners: {},
      style: {},
      className: '',
      _text: '',
      disabled: false,
      type: '',
      id: '',
      appendChild(child) { this.children.push(child); return child; },
      removeChild(child) { this.children = this.children.filter((c) => c !== child); return child; },
      replaceChildren() { this.children = []; this._text = ''; },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      dispatch(type) { for (const fn of this.listeners[type] || []) fn({ type }); },
      findAll(pred) {
        const out = [];
        const visit = (n) => {
          for (const child of n.children || []) {
            if (child.classList && pred(child)) out.push(child);
            visit(child);
          }
        };
        visit(this);
        return out;
      },
      get firstChild() { return this.children[0] || null; },
    });
    Object.defineProperty(node, 'textContent', {
      get() {
        return node._text + node.children.map((c) => c.textContent || '').join('');
      },
      set(v) { node._text = String(v); node.children = []; },
    });
    return node;
  };
  const head = createElement('head');
  const document = {
    createElement,
    createTextNode(text) { return { nodeType: 3, text, textContent: String(text) } },
    head,
    getElementById(id) {
      return head.findAll((el) => el.id === id)[0] || null;
    },
  };
  return { document, createElement };
}

function renderWith(document, viewState, moves) {
  const root = {
    children: [],
    style: {}, className: '', attributes: {},
    appendChild(child) { this.children.push(child); return child; },
    replaceChildren() { this.children = []; },
    findAll(pred) {
      const out = [];
      const visit = (node) => {
        for (const child of node.children || []) {
          if (child.classList && pred(child)) out.push(child);
          visit(child);
        }
      };
      visit(this);
      return out;
    },
    get firstChild() { return this.children[0] || null; },
  };
  const sent = [];
  render(root, viewState, moves, (move) => sent.push(move));
  return { root, sent };
}

test('render shows a roll button and guidance on your turn', () => {
  const { document, createElement } = makeFakeDom();
  globalThis.document = document;
  try {
    const state = create(2);
    const { root, sent } = renderWith(document, view(state, 0), legal(state));
    const buttons = root.findAll((el) => el.tagName === 'button');
    const roll = buttons.find((b) => b.textContent === 'Roll the die');
    assert.ok(roll, 'a roll button is rendered on your turn');
    roll.dispatch('click');
    assert.deepEqual(sent, [{ act: 'roll' }]);
    const status = root.findAll((el) => el.className === 'lud-status')[0];
    assert.ok(status);
    assert.match(status.textContent, /roll the die/i);
    assert.equal(status.attributes.role, 'status');
  } finally {
    delete globalThis.document;
  }
});

test('render wires pawn buttons and the move bar during the move phase', () => {
  const { document } = makeFakeDom();
  globalThis.document = document;
  try {
    const state = movePhase(2, 6, [[YARD, YARD, YARD, YARD], allYard(2)[1]]);
    const { root, sent } = renderWith(document, view(state, 0), legal(state));
    // All four yard slots are playable with a 6.
    const slots = root.findAll((el) => el.classList.contains('lud-slot')
      && el.classList.contains('lud-playable'));
    assert.equal(slots.length, 4, 'yard pawns are playable with a 6');
    slots[1].dispatch('click');
    assert.deepEqual(sent, [{ act: 'move', pawn: 1 }]);
    // The explicit move bar mirrors the board controls.
    const bar = root.findAll((el) => el.className === 'lud-moves')[0];
    assert.ok(bar);
    assert.equal(bar.children.length, 4);
    bar.children[2].dispatch('click');
    assert.deepEqual(sent.at(-1), { act: 'move', pawn: 2 });
  } finally {
    delete globalThis.document;
  }
});

test('render offers nothing to the inactive seat or spectators', () => {
  const { document } = makeFakeDom();
  globalThis.document = document;
  try {
    const state = create(2);
    const { root, sent } = renderWith(document, view(state, 1), []);
    assert.equal(sent.length, 0);
    const playable = root.findAll((el) => el.classList.contains('lud-playable'));
    assert.equal(playable.length, 0);
    const roll = root.findAll((el) => el.tagName === 'button')
      .find((b) => b.textContent === 'Roll the die');
    assert.ok(!roll, 'no roll button for the inactive seat');
    const status = root.findAll((el) => el.className === 'lud-status')[0];
    assert.match(status.textContent, /Waiting for Player 1/);
  } finally {
    delete globalThis.document;
  }
});

test('render highlights destinations and shows the dice', () => {
  const { document } = makeFakeDom();
  globalThis.document = document;
  try {
    const state = movePhase(2, 3, [[7, YARD, YARD, YARD], allYard(2)[1]]);
    const { root } = renderWith(document, view(state, 0), legal(state));
    const targets = root.findAll((el) => el.classList.contains('lud-target'));
    assert.equal(targets.length, 1, 'the destination square is highlighted');
    const die = root.findAll((el) => el.className === 'lud-die')[0];
    assert.equal(die.textContent, '3');
  } finally {
    delete globalThis.document;
  }
});

test('render announces game over and the winner', () => {
  const { document } = makeFakeDom();
  globalThis.document = document;
  try {
    const state = create(2);
    state.over = true;
    state.winner = 1;
    state.pawns[1] = [HOME, HOME, HOME, HOME];
    const { root } = renderWith(document, view(state, 0), []);
    const status = root.findAll((el) => el.className === 'lud-status')[0];
    assert.match(status.textContent, /Player 2 wins/);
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
    assert.match(styles[0].textContent, /\.lud-/);
  } finally {
    delete globalThis.document;
  }
});

test('render includes the inline rules', () => {
  const { document } = makeFakeDom();
  globalThis.document = document;
  try {
    const { root } = renderWith(document, view(create(2), 0), []);
    const details = root.findAll((el) => el.tagName === 'details');
    assert.equal(details.length, 1);
    const p = details[0].findAll((el) => el.tagName === 'p')[0];
    assert.equal(p.textContent, rules);
  } finally {
    delete globalThis.document;
  }
});

test('render throws without a usable root', () => {
  assert.throws(() => render(null, view(create(2), 0), [], () => {}), /root element/);
});
