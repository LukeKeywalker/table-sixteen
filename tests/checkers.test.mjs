// Tests for public/games/checkers.mjs (English draughts).
// Run: node --test tests/checkers.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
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
  rules,
} from "../public/games/checkers.mjs";

const sq = (r, c) => r * 8 + c;
const EMPTY = 0;

function emptyState(over = {}) {
  return {
    board: new Array(64).fill(EMPTY),
    turn: 0,
    quiet: 0,
    moveNo: 1,
    lastMove: null,
    ...over,
  };
}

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

// ---------- minimal DOM stub for render tests ----------
function makeEl(tag, doc) {
  const el = {
    tagName: tag,
    children: [],
    attrs: {},
    listeners: {},
    className: "",
    hidden: false,
    id: "",
    type: "",
    ownerDocument: doc,
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    setAttribute(name, value) {
      this.attrs[name] = String(value);
    },
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    },
    dispatch(type) {
      for (const fn of this.listeners[type] || []) fn({ type });
    },
  };
  let text = "";
  Object.defineProperty(el, "textContent", {
    get() {
      return text;
    },
    set(v) {
      text = String(v);
      el.children.length = 0; // emulate real DOM text replacement
    },
  });
  return el;
}

function makeDoc() {
  const byId = new Map();
  const doc = {
    head: null,
    createElement: (tag) => makeEl(tag, doc),
    getElementById: (gid) => byId.get(gid) || null,
  };
  doc.head = makeEl("head", doc);
  const origAppend = doc.head.appendChild.bind(doc.head);
  doc.head.appendChild = (child) => {
    origAppend(child);
    if (child.id) byId.set(child.id, child);
    return child;
  };
  return doc;
}

function findAll(el, pred, acc = []) {
  if (pred(el)) acc.push(el);
  for (const c of el.children) findAll(c, pred, acc);
  return acc;
}
const byClass = (root, cls) =>
  findAll(root, (e) => (" " + (e.className || "") + " ").includes(` ${cls} `));
const cell = (root, i) =>
  findAll(root, (e) => e.attrs["data-i"] === String(i))[0];

// ---------- contract ----------
test("exports the contract surface", () => {
  assert.equal(id, "checkers");
  assert.equal(typeof name, "string");
  assert.ok(name.length > 0);
  assert.equal(min, 2);
  assert.equal(max, 2);
  for (const fn of [create, legal, apply, result, view, bot, render])
    assert.equal(typeof fn, "function");
  assert.equal(typeof rules, "string");
  assert.ok(rules.length > 20);
});

test("import touches no DOM", () => {
  // The import above already succeeded in plain Node (no document global).
  assert.equal(typeof globalThis.document, "undefined");
});

test("create validates seat count and sets up 12 pieces per side", () => {
  const state = create(2);
  assert.equal(state.turn, 0);
  assert.equal(typeof state.turn, "number");
  assert.equal(state.board.length, 64);
  let n0 = 0;
  let n1 = 0;
  for (let i = 0; i < 64; i++) {
    const p = state.board[i];
    const r = (i / 8) | 0;
    const c = i % 8;
    if (p === 0) continue;
    assert.equal((r + c) % 2, 1, "pieces live on dark squares");
    if (p === 1) {
      n0++;
      assert.ok(r <= 2);
    } else if (p === 3) {
      n1++;
      assert.ok(r >= 5);
    } else assert.fail("unexpected piece code " + p);
  }
  assert.equal(n0, 12);
  assert.equal(n1, 12);
  assert.throws(() => create(1));
  assert.throws(() => create(3));
  // JSON serializable
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state);
});

test("opening position has 7 distinct simple moves for Black", () => {
  const state = create(2);
  const moves = legal(state);
  assert.equal(moves.length, 7);
  const seen = new Set();
  for (const m of moves) {
    assert.equal(m.path.length, 1);
    const row = (m.from / 8) | 0;
    assert.equal(row, 2, "only the front row can move");
    const key = JSON.stringify(m);
    assert.ok(!seen.has(key), "moves are distinct");
    seen.add(key);
  }
});

// ---------- forced captures and chains ----------
test("captures are forced", () => {
  const state = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(4, 3)] = 1; // black man
      b[sq(5, 2)] = 3; // red man in jump range
      b[sq(0, 7)] = 1; // another black man that could move simply
      return b;
    })(),
  });
  const moves = legal(state);
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0], { from: sq(4, 3), path: [sq(6, 1)] });
});

test("chain captures are enumerated to completion", () => {
  const state = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(4, 4)] = 2; // black king
      b[sq(3, 3)] = 3; // red man
      b[sq(1, 1)] = 3; // red man
      b[sq(1, 3)] = 3; // red man
      return b;
    })(),
  });
  const moves = legal(state);
  assert.equal(moves.length, 2);
  const keys = moves.map((m) => JSON.stringify(m)).sort();
  assert.deepEqual(keys, [
    JSON.stringify({ from: sq(4, 4), path: [sq(2, 2), sq(0, 0)] }),
    JSON.stringify({ from: sq(4, 4), path: [sq(2, 2), sq(0, 4)] }),
  ].sort());
  // applying the first chain removes both enemies and moves the king
  const next = apply(state, moves.find((m) => m.path[1] === sq(0, 0)));
  assert.equal(next.board[sq(3, 3)], 0);
  assert.equal(next.board[sq(1, 1)], 0);
  assert.equal(next.board[sq(4, 4)], 0);
  assert.equal(next.board[sq(0, 0)], 2);
  assert.equal(next.turn, 1);
  assert.equal(next.quiet, 0); // capture resets the draw clock
});

test("chains do not revisit pieces; separate targets form separate chains", () => {
  const state = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(4, 4)] = 2; // black king
      b[sq(3, 3)] = 3; // red man
      b[sq(5, 5)] = 3; // red man
      return b;
    })(),
  });
  const moves = legal(state);
  // Two independent single jumps; the king cannot jump the same piece twice
  // (the captured set plus the occupied origin block any revisit).
  assert.equal(moves.length, 2);
  const keys = moves.map((m) => JSON.stringify(m)).sort();
  assert.deepEqual(keys, [
    JSON.stringify({ from: sq(4, 4), path: [sq(2, 2)] }),
    JSON.stringify({ from: sq(4, 4), path: [sq(6, 6)] }),
  ].sort());
});

test("crowning mid-chain ends the turn", () => {
  const state = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(5, 0)] = 1; // black man one row from crowning via jump
      b[sq(6, 1)] = 3; // red man jumped to the king row
      b[sq(6, 3)] = 3; // would allow a king continuation from (7,2)
      return b;
    })(),
  });
  const moves = legal(state);
  assert.deepEqual(moves, [{ from: sq(5, 0), path: [sq(7, 2)] }]);
  const next = apply(state, moves[0]);
  assert.equal(next.board[sq(7, 2)], 2, "crowned as a king");
  assert.equal(next.board[sq(6, 1)], 0, "captured piece removed");
  assert.equal(next.turn, 1, "turn ends at crowning");
});
test("kings move and capture in all four diagonal directions", () => {
  const state = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(4, 4)] = 4; // red king (seat 1)
      return b;
    })(),
    turn: 1,
  });
  const moves = legal(state);
  assert.equal(moves.length, 4);
  for (const m of moves) assert.equal(m.path.length, 1);
  // backward capture for seat 1
  state.board[sq(5, 5)] = 1; // black man behind the king
  const caps = legal(state);
  assert.equal(caps.length, 1);
  assert.deepEqual(caps[0], { from: sq(4, 4), path: [sq(6, 6)] });
});

// ---------- invalid / stale actions ----------
test("apply rejects invalid, malformed and stale moves", () => {
  const state = create(2);
  const snapshot = JSON.stringify(state);
  assert.throws(() => apply(state, null));
  assert.throws(() => apply(state, { from: 0, path: [9] }));
  assert.throws(() => apply(state, { from: 17, path: [17] }));
  assert.throws(() => apply(state, { from: "x", path: [1] }));
  assert.throws(() => apply(null, { from: 17, path: [26] }));
  // a legal move becomes stale after it is played
  const mv = legal(state)[0];
  const next = apply(state, mv);
  assert.throws(() => apply(next, mv), /illegal|invalid/);
  // original state untouched (apply returns a NEW state)
  assert.equal(JSON.stringify(state), snapshot);
  assert.notEqual(next, state);
  assert.notEqual(next.board, state.board);
});

test("apply rejects non-captures when a capture is forced", () => {
  const state = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(4, 3)] = 1;
      b[sq(5, 2)] = 3;
      return b;
    })(),
  });
  assert.throws(() => apply(state, { from: sq(4, 3), path: [sq(3, 2)] }));
});

// ---------- terminal scoring ----------
test("result is null while the game continues", () => {
  assert.equal(result(create(2)), null);
});

test("capturing the last enemy piece wins", () => {
  const state = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(4, 3)] = 1;
      b[sq(5, 2)] = 3; // last red piece
      return b;
    })(),
  });
  assert.equal(result(state), null);
  const next = apply(state, { from: sq(4, 3), path: [sq(6, 1)] });
  const r = result(next);
  assert.deepEqual(r.winners, [0]);
  assert.equal(typeof r.summary, "string");
  assert.ok(r.summary.length > 0);
});

test("a side with no legal moves loses", () => {
  const state = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(4, 3)] = 1; // lone black man, every forward square blocked
      b[sq(5, 2)] = 3;
      b[sq(5, 4)] = 3;
      b[sq(6, 1)] = 3; // blocks the jump landing
      b[sq(6, 5)] = 3; // blocks the other jump landing
      return b;
    })(),
    turn: 0,
  });
  assert.equal(legal(state).length, 0);
  const r = result(state);
  assert.deepEqual(r.winners, [1]);
  assert.ok(r.summary.includes("Black"));
});

test("40 quiet plies produce a draw", () => {
  const state = emptyState({ quiet: 40 });
  const r = result(state);
  assert.deepEqual(r.winners, []);
  assert.ok(r.summary.toLowerCase().includes("draw"));
});

test("king shuffling reaches the draw by the quiet clock", () => {
  let s = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(0, 0)] = 2; // black king
      b[sq(7, 7)] = 4; // red king
      return b;
    })(),
  });
  let b0 = sq(0, 0);
  let b1 = sq(7, 7);
  let plies = 0;
  let r = null;
  while (!r && plies < 60) {
    let mv;
    if (s.turn === 0) {
      const to = b0 === sq(0, 0) ? sq(1, 1) : sq(0, 0);
      mv = { from: b0, path: [to] };
      b0 = to;
    } else {
      const to = b1 === sq(7, 7) ? sq(6, 6) : sq(7, 7);
      mv = { from: b1, path: [to] };
      b1 = to;
    }
    s = apply(s, mv);
    plies++;
    r = result(s);
  }
  assert.ok(r, "game must terminate");
  assert.deepEqual(r.winners, [], "shuffling kings must be a draw");
  assert.equal(plies, 40);
});

// ---------- view ----------
test("view is safe JSON and does not alias state", () => {
  const state = create(2);
  const v = view(state, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(v)), v);
  assert.equal(v.turn, state.turn);
  assert.equal(v.seat, 1);
  assert.notEqual(v.board, state.board);
  v.board[1] = 99;
  assert.equal(state.board[1], 1, "state board untouched");
  assert.equal(v.lastMove, null);
});

// ---------- bot ----------
test("bot plays a legal move, never mutates state, and prefers forced captures", () => {
  const capState = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(4, 3)] = 1;
      b[sq(5, 2)] = 3;
      return b;
    })(),
  });
  const before = JSON.stringify(capState);
  const mv = bot(capState, mulberry32(1));
  assert.equal(JSON.stringify(capState), before, "bot must not mutate");
  const only = legal(capState)[0];
  assert.deepEqual(mv, only, "bot takes the forced capture");
  assert.ok(only.path.length >= 1);
  // the move really is a capture: midpoint holds an enemy piece
  const mid = sq((4 + 6) / 2, (3 + 1) / 2);
  assert.equal(capState.board[mid], 3);

  const state = create(2);
  const snap = JSON.stringify(state);
  const bm = bot(state, mulberry32(7));
  assert.equal(JSON.stringify(state), snap);
  assert.ok(
    legal(state).some((m) => JSON.stringify(m) === JSON.stringify(bm)),
    "bot move is legal"
  );
  // terminal position: no moves -> bot returns null honestly
  const dead = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(4, 3)] = 1;
      b[sq(5, 2)] = 3;
      b[sq(5, 4)] = 3;
      b[sq(6, 1)] = 3;
      b[sq(6, 5)] = 3;
      return b;
    })(),
  });
  assert.equal(bot(dead, mulberry32(2)), null);
});

test("seeded bot progression terminates with a valid result", () => {
  for (const seed of [1, 42, 1337]) {
    let state = create(2);
    const rng = mulberry32(seed);
    let plies = 0;
    let r = result(state);
    while (!r && plies < 500) {
      const mv = bot(state, rng);
      assert.ok(mv, "bot must return a move while the game runs");
      assert.ok(
        legal(state).some((m) => JSON.stringify(m) === JSON.stringify(mv)),
        "bot move is legal at ply " + plies
      );
      state = apply(state, mv);
      plies++;
      r = result(state);
    }
    assert.ok(r, `seed ${seed}: game must terminate (plies=${plies})`);
    assert.ok(Array.isArray(r.winners));
    assert.equal(typeof r.summary, "string");
    for (const w of r.winners) assert.ok(w === 0 || w === 1);
  }
});

test("bot is deterministic for a given seed", () => {
  const run = (seed) => {
    let state = create(2);
    const rng = mulberry32(seed);
    const seq = [];
    let r = result(state);
    let plies = 0;
    while (!r && plies < 300) {
      const mv = bot(state, rng);
      seq.push(JSON.stringify(mv));
      state = apply(state, mv);
      plies++;
      r = result(state);
    }
    return seq.join("|");
  };
  assert.equal(run(99), run(99));
});

test("two seeded bots finish a full tournament game", () => {
  const state = create(2);
  const rngA = mulberry32(11);
  const rngB = mulberry32(22);
  let s = state;
  let plies = 0;
  let r = result(s);
  while (!r && plies < 500) {
    const rng = s.turn === 0 ? rngA : rngB; // each seat uses its own stream
    const mv = bot(s, rng);
    assert.ok(mv);
    s = apply(s, mv);
    plies++;
    r = result(s);
  }
  assert.ok(r, "tournament game terminates");
  if (r.winners.length > 0) {
    // a decisive game must have wiped out or trapped the loser
    assert.ok(r.summary.length > 0);
  }
});

// ---------- render ----------
test("render builds an accessible board and move list", () => {
  const doc = makeDoc();
  const root = makeEl("div", doc);
  const state = create(2);
  const moves = legal(state);
  const sent = [];
  render(root, view(state, 0), moves, (m) => sent.push(m));

  // styles injected once
  assert.ok(doc.getElementById("ck-styles"));
  render(root, view(state, 0), moves, (m) => sent.push(m));
  assert.equal(doc.head.children.length, 1, "styles not duplicated");

  const cells = findAll(root, (e) => e.attrs["data-i"] !== undefined);
  assert.equal(cells.length, 64);
  const dark = byClass(root, "ck-dark");
  const light = byClass(root, "ck-light");
  assert.equal(dark.length, 32);
  assert.equal(light.length, 32);

  // move list fallback: 7 buttons, clicking sends the move
  const moveButtons = byClass(root, "ck-moves")[0].children;
  assert.equal(moveButtons.length, 7);
  moveButtons[0].dispatch("click");
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], moves[0]);

  // board interaction: select origin 19 (2,3), destination 26 (3,2)
  const sent2 = [];
  const root2 = makeEl("div", doc);
  render(root2, view(state, 0), moves, (m) => sent2.push(m));
  cell(root2, 19).dispatch("click");
  assert.ok(cell(root2, 19).className.includes("ck-sel"));
  assert.ok(cell(root2, 26).className.includes("ck-dest"));
  cell(root2, 26).dispatch("click");
  assert.equal(sent2.length, 1);
  assert.deepEqual(sent2[0], { from: 19, path: [26] });
});

test("render offers a path chooser when capture steps collide", () => {
  const doc = makeDoc();
  const root = makeEl("div", doc);
  const state = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(5, 4)] = 2; // black king on a dark square
      b[sq(4, 3)] = 3; // red man
      b[sq(2, 1)] = 3; // red man
      b[sq(2, 3)] = 3; // red man
      return b;
    })(),
  });
  const moves = legal(state);
  assert.equal(moves.length, 2, "two chains share the first landing");
  const sent = [];
  render(root, view(state, 0), moves, (m) => sent.push(m));
  cell(root, sq(5, 4)).dispatch("click"); // select the king
  cell(root, sq(3, 2)).dispatch("click"); // shared first step
  const chooser = byClass(root, "ck-chooser")[0];
  assert.equal(chooser.hidden, false);
  assert.equal(chooser.children.length, 3); // title + 2 path buttons
  chooser.children[2].dispatch("click");
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    from: sq(5, 4),
    path: [sq(3, 2), sq(1, 4)],
  });
});

test("render shows a spectator board with no controls", () => {
  const doc = makeDoc();
  const root = makeEl("div", doc);
  const state = create(2);
  const sent = [];
  render(root, view(state, 0), [], (m) => sent.push(m));
  const status = byClass(root, "ck-status")[0];
  assert.ok(status.textContent.includes("Spectating"));
  assert.equal(byClass(root, "ck-moves")[0].children.length, 0);
  cell(root, 19).dispatch("click"); // no piece is selectable
  cell(root, 26).dispatch("click");
  assert.equal(sent.length, 0);
});

test("render marks the last move and kings", () => {
  const doc = makeDoc();
  const root = makeEl("div", doc);
  const state = emptyState({
    board: (() => {
      const b = new Array(64).fill(0);
      b[sq(4, 3)] = 2; // black king on a dark square
      return b;
    })(),
    lastMove: { from: sq(5, 4), path: [sq(4, 3)] },
  });
  render(root, view(state, 0), legal(state), () => {});
  assert.ok(cell(root, sq(5, 4)).className.includes("ck-last"));
  assert.ok(cell(root, sq(4, 3)).className.includes("ck-last"));
  const king = byClass(root, "ck-king");
  assert.equal(king.length, 1);
});
