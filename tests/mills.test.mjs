import test from 'node:test';
import assert from 'node:assert/strict';
import * as mills from '../public/games/mills.mjs';

const { id, name, min, max, create, legal, apply, result, view, bot, render } = mills;

// Deterministic LCG for seeded tests.
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function emptyBoard() {
  return Array(24).fill(null);
}

// Build a synthetic state (movement phase unless overridden).
function makeState(overrides = {}) {
  const board = emptyBoard();
  const state = {
    players: 2,
    turn: 0,
    board,
    hand: [0, 0],
    pendingRemoval: false,
    plies: 0,
    lastMove: null,
    history: [],
    rng: Math.random,
    ...overrides,
  };
  state.history.push(
    state.board.map(v => (v === null ? '.' : String(v))).join('')
    + '|' + state.turn + '|' + state.hand.join(',') + '|-',
  );
  return state;
}

// ---------- module contract ----------

test('exports the shared contract', () => {
  assert.equal(id, 'mills');
  assert.equal(typeof name, 'string');
  assert.ok(name.length > 0);
  assert.equal(min, 2);
  assert.equal(max, 2);
  for (const fn of [create, legal, apply, result, view, bot, render]) {
    assert.equal(typeof fn, 'function');
  }
});

test('create validates player count and initial state', () => {
  const s = create(2);
  assert.equal(s.turn, 0);
  assert.equal(s.board.length, 24);
  assert.ok(s.board.every(v => v === null));
  assert.deepEqual(s.hand, [9, 9]);
  assert.equal(result(s), null);
  assert.throws(() => create(3));
  assert.throws(() => create(1));
  // default rng works
  assert.doesNotThrow(() => create(2));
});

// ---------- legal / apply ----------

test('opening legal moves are the 24 distinct placements', () => {
  const s = create(2);
  const moves = legal(s);
  assert.equal(moves.length, 24);
  assert.equal(new Set(moves.map(m => JSON.stringify(m))).size, 24);
  assert.ok(moves.every(m => m.type === 'place'));
});

test('apply returns a NEW state and never mutates the input', () => {
  const s = create(2);
  const before = JSON.stringify(s);
  const next = apply(s, { type: 'place', point: 0 });
  assert.notEqual(next, s);
  assert.equal(JSON.stringify(s), before, 'original state mutated');
  assert.equal(next.board[0], 0);
  assert.deepEqual(next.hand, [8, 9]);
  assert.equal(next.turn, 1);
});

test('invalid actions are rejected', () => {
  const s0 = create(2);
  const s = apply(s0, { type: 'place', point: 5 });
  assert.throws(() => apply(s, { type: 'place', point: 5 }), /illegal/); // occupied
  assert.throws(() => apply(s, { type: 'place', point: 24 }), /illegal/); // out of range
  assert.throws(() => apply(s, { type: 'move', from: 0, to: 1 }), /illegal/); // still placing
  assert.throws(() => apply(s, { type: 'remove', point: 0 }), /illegal/); // no mill pending
  assert.throws(() => apply(s, null), /invalid/);
  assert.throws(() => apply(s, { type: 'fly', point: 3 }), /invalid|illegal/);
  // move with wrong from/to pairing
  assert.throws(() => apply(s, { type: 'move', from: 5, to: 6 }), /illegal/);
});

test('applying to a finished game throws', () => {
  const s = makeState({
    turn: 0,
    board: (() => {
      const b = emptyBoard();
      b[0] = 0; b[1] = 0; // seat 1 has only 2 pieces total
      b[12] = 1; b[13] = 1;
      return b;
    })(),
  });
  assert.ok(result(s));
  assert.throws(() => apply(s, legal(create(2))[0]), /over|illegal/);
});

// ---------- mills and removals ----------

test('forming a mill forces a removal turn', () => {
  const s = create(2);
  // seat 0 occupies 0 and 1, seat 1 occupies 8 and 10 (no mill)
  s.board[0] = 0; s.board[1] = 0;
  s.board[8] = 1; s.board[10] = 1;
  s.hand = [8, 8];
  s.history = [];
  const moves = legal(s);
  assert.ok(moves.some(m => m.type === 'place' && m.point === 2));
  const after = apply(s, { type: 'place', point: 2 });
  assert.equal(after.pendingRemoval, true);
  assert.equal(after.turn, 0, 'turn stays with the mill former');
  const removals = legal(after);
  assert.ok(removals.length > 0);
  assert.ok(removals.every(m => m.type === 'remove'));
  // seat 1 pieces are 8 and 10, neither in a mill
  assert.deepEqual(removals.map(m => m.point).sort((a, b) => a - b), [8, 10]);
  const done = apply(after, { type: 'remove', point: 8 });
  assert.equal(done.pendingRemoval, false);
  assert.equal(done.turn, 1);
  assert.equal(done.board[8], null);
});

test('pieces in a mill are protected unless all are milled', () => {
  const s = makeState({
    turn: 0,
    pendingRemoval: true,
    board: (() => {
      const b = emptyBoard();
      b[12] = 1; b[13] = 1; b[14] = 1; // seat 1 mill
      b[16] = 1;                        // seat 1 free piece
      b[0] = 0; b[1] = 0; b[2] = 0;     // seat 0 just milled
      return b;
    })(),
  });
  const targets = legal(s).map(m => m.point);
  assert.deepEqual(targets, [16], 'only the non-milled piece is removable');

  const s2 = makeState({
    turn: 0,
    pendingRemoval: true,
    board: (() => {
      const b = emptyBoard();
      b[12] = 1; b[13] = 1; b[14] = 1; // all seat 1 pieces milled
      b[0] = 0; b[1] = 0; b[2] = 0;
      return b;
    })(),
  });
  const targets2 = legal(s2).map(m => m.point);
  assert.deepEqual(targets2.sort((a, b) => a - b), [12, 13, 14]);
});

test('removal cannot target your own pieces or empty points', () => {
  const s = makeState({ turn: 0, pendingRemoval: true, board: (() => {
    const b = emptyBoard();
    b[12] = 1; b[16] = 1; b[20] = 1; b[0] = 0; b[1] = 0; b[2] = 0;
    return b;
  })() });
  assert.throws(() => apply(s, { type: 'remove', point: 0 })); // own piece
  assert.throws(() => apply(s, { type: 'remove', point: 5 })); // empty
  assert.throws(() => apply(s, { type: 'place', point: 5 }));  // wrong action
});

// ---------- movement and flying ----------

test('movement phase uses adjacency only', () => {
  const s = makeState({
    turn: 0,
    board: (() => {
      const b = emptyBoard();
      b[0] = 0; b[4] = 0; b[8] = 0; b[16] = 0; // four pieces: no flying
      b[12] = 1; b[13] = 1; b[14] = 1; b[15] = 1;
      return b;
    })(),
  });
  const moves = legal(s);
  assert.ok(moves.every(m => m.type === 'move'));
  // point 0 neighbors are 1 and 7 only
  const from0 = moves.filter(m => m.from === 0).map(m => m.to).sort((a, b) => a - b);
  assert.deepEqual(from0, [1, 7]);
});

test('three pieces may fly to any empty point', () => {
  const s = makeState({
    turn: 0,
    board: (() => {
      const b = emptyBoard();
      b[0] = 0; b[1] = 0; b[2] = 0;
      b[12] = 1; b[13] = 1; b[14] = 1;
      return b;
    })(),
  });
  const moves = legal(s);
  // 3 pieces x 18 empty points (6 occupied)
  assert.equal(moves.length, 54);
  assert.ok(moves.some(m => m.from === 0 && m.to === 16), 'fly to non-adjacent point');
});

test('a player with no legal move loses', () => {
  const s = makeState({
    turn: 0,
    board: (() => {
      const b = emptyBoard();
      b[0] = 0; b[4] = 0; b[8] = 0; b[16] = 0; // four pieces, all boxed in
      b[1] = 1; b[7] = 1; b[3] = 1; b[5] = 1; b[9] = 1; b[15] = 1; b[17] = 1; b[23] = 1;
      return b;
    })(),
  });
  const r = result(s);
  assert.deepEqual(r.winners, [1]);
  assert.equal(typeof r.summary, 'string');
  assert.deepEqual(legal(s), []);
});

test('reduced below three pieces loses', () => {
  const s = makeState({
    turn: 1,
    board: (() => {
      const b = emptyBoard();
      b[0] = 0; b[1] = 0; b[2] = 0;
      b[12] = 1; b[13] = 1; // seat 1 has only two
      return b;
    })(),
  });
  const r = result(s);
  assert.deepEqual(r.winners, [0]);
});

test('threefold repetition is a draw', () => {
  const s0 = makeState({
    turn: 0,
    board: (() => {
      const b = emptyBoard();
      b[0] = 0; b[4] = 0; b[8] = 0; b[16] = 0;
      b[12] = 1; b[14] = 1; b[20] = 1; b[22] = 1;
      return b;
    })(),
  });
  let s = s0;
  let r = null;
  const cycle = [
    { type: 'move', from: 0, to: 1 },
    { type: 'move', from: 12, to: 13 },
    { type: 'move', from: 1, to: 0 },
    { type: 'move', from: 13, to: 12 },
  ];
  for (let i = 0; i < 16 && !r; i++) {
    s = apply(s, cycle[i % 4]);
    r = result(s);
  }
  assert.ok(r, 'game should end in a draw');
  assert.deepEqual(r.winners, []);
  assert.match(r.summary, /draw/i);
});

// ---------- bot ----------

function playSeededGame(seed, maxPlies = 400) {
  const rng = lcg(seed);
  let s = create(2, rng);
  const trace = [];
  let plies = 0;
  while (!result(s) && plies < maxPlies) {
    const moves = legal(s);
    const mv = bot(s, rng);
    assert.ok(mv, 'bot must return a move while the game is live');
    assert.ok(moves.some(m => JSON.stringify(m) === JSON.stringify(mv)),
      'bot move must be legal');
    const prev = s;
    const prevJson = JSON.stringify(prev);
    s = apply(s, mv);
    assert.equal(JSON.stringify(prev), prevJson, 'apply must not mutate the previous state');
    trace.push(mv);
    plies++;
  }
  return { state: s, trace, plies };
}

test('seeded bot games terminate legally and deterministically', () => {
  for (const seed of [1, 7, 42, 1234, 99999]) {
    const a = playSeededGame(seed);
    const b = playSeededGame(seed);
    assert.ok(result(a.state), `seed ${seed}: game must finish within 400 plies`);
    assert.equal(a.plies, b.plies);
    assert.deepEqual(a.trace, b.trace, `seed ${seed}: bot must be deterministic`);
    assert.ok(a.plies > 10, 'sanity: game should not end instantly');
  }
});

test('bot prefers completing a mill when available', () => {
  const s = makeState({
    turn: 0,
    hand: [7, 4],
    board: (() => {
      const b = emptyBoard();
      b[0] = 0; b[1] = 0;            // seat 0 can mill with 2
      b[8] = 1; b[9] = 1; b[10] = 1; // seat 1 mill exists
      b[16] = 1; b[17] = 1;
      return b;
    })(),
  });
  const mv = bot(s, lcg(5));
  assert.equal(mv.type, 'place');
  assert.equal(mv.point, 2);
});

test('bot removes a threatening piece over an inert one', () => {
  // seat 0 milled; seat 1 has a piece completing a two-in-line plus an isolated one
  const s = makeState({
    turn: 0,
    pendingRemoval: true,
    board: (() => {
      const b = emptyBoard();
      b[0] = 0; b[1] = 0; b[2] = 0;      // seat 0 mill, just formed
      b[8] = 1; b[9] = 1;                 // seat 1 open two on top-middle line
      b[20] = 1;                          // isolated
      return b;
    })(),
  });
  const mv = bot(s, lcg(3));
  assert.equal(mv.type, 'remove');
  assert.ok(mv.point === 8 || mv.point === 9, 'should remove a piece in the open two');
});

// ---------- view ----------

test('view is safe JSON and exposes no hidden information issues', () => {
  const s = create(2);
  const s2 = apply(s, { type: 'place', point: 0 });
  const v = view(s2, 1);
  const round = JSON.parse(JSON.stringify(v));
  assert.deepEqual(round, v);
  assert.equal(v.board.length, 24);
  assert.equal(v.board[0], 0);
  assert.equal(v.turn, 1);
  assert.equal(v.you, 1);
  assert.deepEqual(v.hand, [8, 9]);
  assert.equal(v.result, null);
  // mutating the view must not affect the state
  v.board[0] = 99;
  assert.equal(s2.board[0], 0);
});

test('view reports the result when the game ends', () => {
  const s = makeState({
    turn: 0,
    board: (() => {
      const b = emptyBoard();
      b[0] = 0; b[1] = 0; b[2] = 0;
      b[12] = 1; b[13] = 1;
      return b;
    })(),
  });
  const v = view(s, 0);
  assert.deepEqual(v.result.winners, [0]);
});

// ---------- render (mock DOM) ----------

function makeMockDoc() {
  const byId = new Map();
  function makeEl(tag) {
    const el = {
      tagName: tag,
      children: [],
      attributes: {},
      listeners: {},
      disabled: false,
      type: '',
      _text: '',
      _cls: new Set(),
      get textContent() { return this._text; },
      set textContent(v) { this._text = v; this.children = []; },
      get className() { return [...this._cls].join(' '); },
      set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); },
      classList: {
        add: (...cs) => { for (const c of cs) el._cls.add(c); },
        remove: (...cs) => { for (const c of cs) el._cls.delete(c); },
        contains: c => el._cls.has(c),
      },
      get id() { return this._id || ''; },
      set id(v) { this._id = v; byId.set(v, el); },
      appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k]; },
      addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); },
      click() { for (const fn of this.listeners.click || []) fn(); },
    };
    return el;
  }
  const doc = {
    head: makeEl('head'),
    createElement: tag => makeEl(tag),
    createElementNS: (ns, tag) => makeEl(tag),
    getElementById: idv => byId.get(idv) || null,
  };
  return doc;
}

function collectButtons(root) {
  const out = [];
  const walk = el => {
    for (const c of el.children || []) {
      if (c.tagName === 'button' && c.attributes['data-point'] !== undefined) out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}

test('render builds a playable board and sends moves on click', () => {
  const doc = makeMockDoc();
  const root = doc.createElement('div');
  root.ownerDocument = doc;

  const s = create(2);
  const v = view(s, 0);
  const moves = legal(s);
  const sent = [];
  render(root, v, moves, mv => sent.push(mv));

  const buttons = collectButtons(root);
  assert.equal(buttons.length, 24);
  const enabled = buttons.filter(b => !b.disabled);
  assert.equal(enabled.length, 24, 'all empty points playable during placement');

  // Click point 7 via its data-point attribute.
  const target = buttons.find(b => b.attributes['data-point'] === '7');
  target.click();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { type: 'place', point: 7 });
});

test('render supports two-step move selection and removal clicks', () => {
  const doc = makeMockDoc();
  const root = doc.createElement('div');
  root.ownerDocument = doc;
  const sent = [];

  // Movement phase: seat 0 piece at 0, seat 1 pieces at 12/13/14.
  const s = makeState({
    turn: 0,
    board: (() => {
      const b = emptyBoard();
      b[0] = 0; b[4] = 0; b[8] = 0;
      b[12] = 1; b[13] = 1; b[14] = 1;
      return b;
    })(),
  });
  const moves = legal(s);
  render(root, view(s, 0), moves, mv => sent.push(mv));
  let buttons = collectButtons(root);
  const from = buttons.find(b => b.attributes['data-point'] === '0');
  from.click(); // select
  const to = buttons.find(b => b.attributes['data-point'] === '1');
  to.click();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { type: 'move', from: 0, to: 1 });

  // Removal phase rendering.
  const s2 = makeState({
    turn: 0,
    pendingRemoval: true,
    board: (() => {
      const b = emptyBoard();
      b[0] = 0; b[1] = 0; b[2] = 0;
      b[12] = 1; b[16] = 1; b[20] = 1;
      return b;
    })(),
  });
  const sent2 = [];
  render(root, view(s2, 0), legal(s2), mv => sent2.push(mv));
  buttons = collectButtons(root);
  const own = buttons.find(b => b.attributes['data-point'] === '0');
  assert.equal(own.disabled, true, 'own piece not clickable during removal');
  const oppFree = buttons.find(b => b.attributes['data-point'] === '16');
  assert.equal(oppFree.disabled, false);
  oppFree.click();
  assert.deepEqual(sent2, [{ type: 'remove', point: 16 }]);
});

test('render with empty moves shows a spectator board', () => {
  const doc = makeMockDoc();
  const root = doc.createElement('div');
  root.ownerDocument = doc;
  const s = create(2);
  render(root, view(s, 0), [], () => { throw new Error('spectator must not send'); });
  const buttons = collectButtons(root);
  assert.equal(buttons.length, 24);
  assert.ok(buttons.every(b => b.disabled));
});

test('render works after a finished game and shows the winner', () => {
  const doc = makeMockDoc();
  const root = doc.createElement('div');
  root.ownerDocument = doc;
  const s = makeState({
    turn: 0,
    board: (() => {
      const b = emptyBoard();
      b[0] = 0; b[1] = 0; b[2] = 0;
      b[12] = 1; b[13] = 1;
      return b;
    })(),
  });
  render(root, view(s, 0), [], () => {});
  const text = [];
  const walk = el => { if (el._text) text.push(el._text); for (const c of el.children) walk(c); };
  walk(root);
  assert.ok(text.some(t => /Player 1 wins/i.test(t)), 'result should be announced');
});