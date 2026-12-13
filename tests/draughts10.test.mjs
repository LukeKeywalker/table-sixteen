import test from "node:test";
import assert from "node:assert/strict";
import { id, name, min, max, create, legal, apply, result, view, bot, render } from "../public/games/draughts10.mjs";

const SIZE = 10;
const jclone = (x) => JSON.parse(JSON.stringify(x));
const jkey = (x) => JSON.stringify(x);

// Deterministic rng for seeded progression tests.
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

function emptyState() {
  const s = create(2);
  for (const row of s.board) row.fill(0);
  return s;
}

function place(state, r, c, code) {
  state.board[r][c] = code;
  return state;
}

test("exports identity metadata", () => {
  assert.equal(id, "draughts10");
  assert.equal(typeof name, "string");
  assert.ok(name.length > 0);
  assert.equal(min, 2);
  assert.equal(max, 2);
  for (const fn of [create, legal, apply, result, view, bot, render]) {
    assert.equal(typeof fn, "function");
  }
});

test("create rejects wrong player counts", () => {
  assert.throws(() => create(1));
  assert.throws(() => create(3));
  assert.throws(() => create(0));
});

test("initial position has 20 men per side on dark squares", () => {
  const s = create(2);
  const count = [0, 0];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const code = s.board[r][c];
      const dark = (r + c) % 2 === 1;
      if (code === 0) continue;
      assert.ok(dark, `piece on light square ${r},${c}`);
      if (code === 1 || code === 2) {
        count[0]++;
        assert.ok(r >= 6, `seat 0 piece in row ${r}`);
      } else {
        count[1]++;
        assert.ok(r <= 3, `seat 1 piece in row ${r}`);
      }
    }
  }
  assert.deepEqual(count, [20, 20]);
  assert.equal(s.turn, 0);
  assert.equal(result(s), null);
});

test("opening position offers 9 distinct quiet moves", () => {
  const s = create(2);
  const moves = legal(s);
  // Front row (row 6) has 5 men on columns 1,3,5,7,9; the man on column 9 has
  // only one forward diagonal available.
  assert.equal(moves.length, 9);
  const keys = new Set(moves.map(jkey));
  assert.equal(keys.size, 9, "moves must be distinct");
  for (const m of moves) {
    assert.equal(m.captured.length, 0);
    assert.equal(m.steps.length, 1);
    assert.equal(m.from[0], 6);
  }
});

test("captures are compulsory", () => {
  const s = emptyState();
  place(s, 6, 3, 1); // seat 0 man
  place(s, 5, 4, 3); // seat 1 man in front-right
  place(s, 8, 1, 1); // seat 0 man far away, could step quietly
  const moves = legal(s);
  assert.equal(moves.length, 1);
  assert.ok(moves[0].captured.length > 0, "quiet move offered despite capture");
  assert.deepEqual(moves[0].from, [6, 3]);
  assert.deepEqual(moves[0].steps, [[4, 5]]);
  assert.deepEqual(moves[0].captured, [[5, 4]]);
});

test("majority rule keeps only the longest capture sequence", () => {
  const s = emptyState();
  // Option A: (6,3) jumps (5,4)->(4,5), then (3,6)->(2,7): captures 2.
  place(s, 6, 3, 1);
  place(s, 5, 4, 3);
  place(s, 3, 6, 3);
  // Option B: (8,7) jumps (7,8)->(6,9): captures 1.
  place(s, 8, 7, 1);
  place(s, 7, 8, 3);
  const moves = legal(s);
  assert.ok(moves.length > 0);
  for (const m of moves) {
    assert.equal(m.captured.length, 2, "shorter capture sequence was not filtered out");
  }
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0].from, [6, 3]);
  assert.deepEqual(moves[0].steps, [[4, 5], [2, 7]]);
  assert.deepEqual(moves[0].captured, [[5, 4], [3, 6]]);
});

test("man captures backwards too", () => {
  const s = emptyState();
  place(s, 5, 4, 1); // seat 0 man
  place(s, 6, 5, 3); // seat 1 man BEHIND it (seat 0 moves up)
  const moves = legal(s);
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0].steps, [[7, 6]]);
  assert.deepEqual(moves[0].captured, [[6, 5]]);
});

test("flying king captures from distance with multiple landing squares", () => {
  const s = emptyState();
  place(s, 7, 2, 2); // seat 0 king on a dark square
  place(s, 4, 5, 3); // enemy on the up-right diagonal, squares between empty
  const moves = legal(s);
  assert.equal(moves.length, 2, "both landing squares (6,3) and (5,4) must be offered");
  const landings = moves.map((m) => jkey(m.steps[0])).sort();
  assert.deepEqual(landings, [jkey([5, 4]), jkey([6, 3])]);
  for (const m of moves) assert.deepEqual(m.captured, [[4, 5]]);
});

test("king capture continues in another direction and obeys majority rule", () => {
  const s = emptyState();
  place(s, 7, 2, 2); // seat 0 king
  place(s, 4, 5, 3); // first victim
  place(s, 3, 2, 3); // second victim reachable only after landing on (5,4)
  const moves = legal(s);
  // Landing (6,3) yields only 1 capture; landing (5,4) yields 2 -> majority rule
  // keeps only the (5,4) branch. From (5,4) up-left, (4,3) is the empty landing
  // square in front of victim (3,2).
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0].steps, [[5, 4], [4, 3]]);
  assert.deepEqual(moves[0].captured, [[4, 5], [3, 2]]);
});

test("captured pieces remain blockers: king cannot jump two pieces in a line", () => {
  const s = emptyState();
  place(s, 7, 6, 2); // seat 0 king
  place(s, 5, 4, 3); // victim 1, landing (6,5) available
  place(s, 4, 3, 3); // victim 2 directly behind victim 1
  const moves = legal(s);
  // The king can only capture the FIRST piece in the ray, landing on (6,5);
  // from there the captured (5,4) is still a blocker, so no second capture.
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0].steps, [[6, 5]]);
  assert.deepEqual(moves[0].captured, [[5, 4]]);
});

test("apply returns a NEW state and never mutates the original", () => {
  const s = create(2);
  const before = jclone(s);
  const move = legal(s)[0];
  const next = apply(s, move);
  assert.notEqual(next, s);
  assert.notEqual(next.board, s.board);
  assert.deepEqual(s, before, "original state was mutated");
  assert.equal(next.turn, 1);
  assert.equal(next.moveNo, 1);
  const code = s.board[move.from[0]][move.from[1]];
  assert.equal(next.board[move.steps[0][0]][move.steps[0][1]], code);
  assert.equal(next.board[move.from[0]][move.from[1]], 0);
});

test("apply rejects illegal, stale and malformed moves", () => {
  const s = create(2);
  assert.throws(() => apply(s, { from: [0, 0], steps: [[1, 1]], captured: [] }), /illegal/);
  assert.throws(() => apply(s, { from: [6, 1], steps: [[5, 0]], captured: [[9, 9]] }), /illegal/);
  assert.throws(() => apply(s, null));
  assert.throws(() => apply(s, {}));
  const move = legal(s)[0];
  const next = apply(s, move);
  assert.throws(() => apply(next, move), /illegal/, "the same move played twice must be rejected");
});

test("man is crowned on reaching the last row", () => {
  const s = emptyState();
  place(s, 1, 2, 1); // seat 0 man one step from row 0
  place(s, 9, 0, 3); // distant seat 1 man so the game is not already decided
  const moves = legal(s);
  const step = moves.find((m) => m.steps[0][0] === 0);
  assert.ok(step);
  const next = apply(s, step);
  const [lr, lc] = step.steps[0];
  assert.equal(next.board[lr][lc], 2, "man must become a king");
});

test("man crowning mid-capture stays a man unless the sequence ends there", () => {
  const s = emptyState();
  // (2,1) jumps (1,2) landing (0,3) [crowning row], then jumps (1,4) landing (2,5).
  place(s, 2, 1, 1);
  place(s, 1, 2, 3);
  place(s, 1, 4, 3);
  const moves = legal(s);
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0].steps, [[0, 3], [2, 5]]);
  const next = apply(s, moves[0]);
  assert.equal(next.board[2][5], 1, "must remain a man when the sequence continues past row 0");
  // A sequence that ENDS on the crowning row crowns.
  const s2 = emptyState();
  place(s2, 2, 1, 1);
  place(s2, 1, 2, 3);
  const m2 = legal(s2);
  assert.equal(m2.length, 1);
  const n2 = apply(s2, m2[0]);
  assert.equal(n2.board[0][3], 2, "must be crowned when the capture ends on row 0");
});

test("result: annihilation wins", () => {
  const s = emptyState();
  place(s, 5, 4, 1); // only seat 0 piece
  const r = result(s);
  assert.deepEqual(r.winners, [0]);
  assert.equal(typeof r.summary, "string");
});

test("result: quiet-move draw", () => {
  const s = create(2);
  s.quietMoves = 60;
  const r = result(s);
  assert.deepEqual(r.winners, []);
  assert.equal(typeof r.summary, "string");
});

test("apply throws on a finished state", () => {
  const s = emptyState();
  place(s, 5, 4, 1);
  assert.notEqual(result(s), null);
  assert.throws(() => apply(s, legal(s)[0]), /finished/);
});

test("capturedBy counters track captures", () => {
  const s = emptyState();
  place(s, 6, 3, 1);
  place(s, 5, 4, 3);
  const next = apply(s, legal(s)[0]);
  assert.deepEqual(next.capturedBy, [1, 0]);
});

test("view is JSON-safe and seat-tagged", () => {
  const s = create(2);
  const v0 = view(s, 0);
  const v1 = view(s, 1);
  assert.deepEqual(jclone(v0), v0);
  assert.deepEqual(jclone(v1), v1);
  assert.equal(v0.seat, 0);
  assert.equal(v1.seat, 1);
  assert.equal(v0.turn, 0);
  assert.deepEqual(v0.board, v1.board); // open information game
  assert.equal(v0.result, null);
  // view board is a copy
  v0.board[0][0] = 99;
  assert.notEqual(s.board[0][0], 99);
});

test("bot returns a legal move and is deterministic for a given seed", () => {
  const s = create(2);
  const m1 = bot(s, mulberry32(42));
  const m2 = bot(create(2), mulberry32(42));
  assert.deepEqual(m1, m2);
  const moves = legal(s);
  assert.ok(moves.some((m) => jkey(m) === jkey(m1)));
});

test("seeded bot progression: legal, immutable, meaningful progress", () => {
  for (const seed of [1, 7, 2024]) {
    const rng = mulberry32(seed);
    let s = create(2);
    let plies = 0;
    const limit = 300;
    while (plies < limit) {
      const res = result(s);
      if (res !== null) break;
      const move = bot(s, rng);
      assert.ok(move !== null && move !== undefined, "bot returned no move");
      const legalMoves = legal(s);
      assert.ok(
        legalMoves.some((m) => jkey(m) === jkey(move)),
        `bot produced an illegal move (seed ${seed}, ply ${plies})`
      );
      const prev = s;
      s = apply(s, move);
      assert.notEqual(s, prev, "apply must return a new state object");
      plies++;
    }
    assert.ok(plies > 50, `game did not make meaningful progress (seed ${seed})`);
  }
});

test("seeded bot progression finishes an endgame decisively", () => {
  for (const seed of [3, 11]) {
    const rng = mulberry32(seed);
    const s = emptyState();
    place(s, 8, 1, 1);
    place(s, 8, 3, 1);
    place(s, 8, 5, 1);
    place(s, 1, 4, 3);
    place(s, 1, 6, 3);
    place(s, 1, 8, 3);
    let plies = 0;
    let cur = s;
    let res = null;
    while (plies < 200) {
      res = result(cur);
      if (res !== null) break;
      const move = bot(cur, rng);
      assert.ok(move !== null);
      cur = apply(cur, move);
      plies++;
    }
    assert.notEqual(res, null, `endgame did not terminate (seed ${seed})`);
    assert.ok(Array.isArray(res.winners));
    assert.ok(res.winners.length <= 1, "two-player game has at most one winner");
    assert.equal(typeof res.summary, "string");
  }
});

test("bot prefers majority captures over fewer", () => {
  const s = emptyState();
  place(s, 6, 3, 1);
  place(s, 5, 4, 3);
  place(s, 3, 6, 3);
  place(s, 8, 7, 1);
  place(s, 7, 8, 3);
  const move = bot(s, mulberry32(5));
  assert.equal(move.captured.length, 2);
});

test("importing the module does not touch the DOM", () => {
  // If DOM were required at import time this module would have failed to load.
  assert.equal(typeof globalThis.document, "undefined");
  assert.equal(typeof render, "function");
});
// ---------------------------------------------------------------------------
// Render contract tests with a minimal DOM stub (no browser needed).
// ---------------------------------------------------------------------------

function fakeNode(tag) {
  return {
    tagName: tag,
    children: [],
    attrs: {},
    listeners: {},
    className: "",
    textContent: "",
    disabled: false,
    type: "",
    ownerDocument: null,
    classList: {
      _s: new Set(),
      add(c) {
        this._s.add(c);
      },
      remove(c) {
        this._s.delete(c);
      },
      contains(c) {
        return this._s.has(c);
      },
    },
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    appendChild(ch) {
      this.children.push(ch);
      ch.ownerDocument = this.ownerDocument;
      return ch;
    },
    addEventListener(ev, fn) {
      (this.listeners[ev] = this.listeners[ev] || []).push(fn);
    },
    click() {
      for (const fn of this.listeners.click || []) fn();
    },
  };
}

function fakeDoc() {
  const doc = {
    head: fakeNode("head"),
    createElement: (tag) => fakeNode(tag),
  };
  return doc;
}

function findCells(root) {
  const wrap = root.children[0];
  const grid = wrap.children.find((n) => n.className === "d10-board");
  return grid.children;
}

test("render builds an accessible 10x10 board and plays a move via clicks", () => {
  const doc = fakeDoc();
  const root = fakeNode("div");
  root.ownerDocument = doc;
  const s = create(2);
  const moves = legal(s);
  const sent = [];
  render(root, view(s, 0), moves, (m) => sent.push(m));

  const cells = findCells(root);
  assert.equal(cells.length, 100);
  const status = root.children[0].children[0];
  assert.match(status.textContent, /Your move/);

  // Seat 0 man on (6,1): button at grid index 6*10+1 (seat 0 sees rows top-down).
  const from = cells[6 * 10 + 1];
  assert.ok(from.className.includes("d10-darkcell"));
  from.click();
  assert.ok(from.classList.contains("d10-sel"), "selected piece must be highlighted");
  // Landings (5,0) and (5,2) highlighted as targets.
  assert.ok(cells[5 * 10 + 0].classList.contains("d10-target"));
  assert.ok(cells[5 * 10 + 2].classList.contains("d10-target"));
  cells[5 * 10 + 0].click();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { from: [6, 1], steps: [[5, 0]], captured: [] });
});

test("render disables interaction for spectators and shows result", () => {
  const doc = fakeDoc();
  const root = fakeNode("div");
  root.ownerDocument = doc;
  const s = create(2);
  render(root, view(s, 1), [], () => {});
  const cells = findCells(root);
  const darks = cells.filter((c) => c.className.includes("d10-darkcell"));
  assert.ok(darks.length > 0);
  for (const d of darks) assert.equal(d.disabled, true, "spectator cells must be disabled");
  const status = root.children[0].children[0];
  assert.match(status.textContent, /Spectating/);

  // Finished game view.
  const s2 = emptyState();
  place(s2, 5, 4, 1);
  const root2 = fakeNode("div");
  root2.ownerDocument = doc;
  render(root2, view(s2, 0), [], () => {});
  assert.match(root2.children[0].children[0].textContent, /Game over/);
});

test("render advances multi-step capture sequences click by click", () => {
  const doc = fakeDoc();
  const root = fakeNode("div");
  root.ownerDocument = doc;
  const s = emptyState();
  place(s, 6, 3, 1);
  place(s, 5, 4, 3);
  place(s, 3, 6, 3);
  place(s, 9, 0, 3);
  const moves = legal(s);
  assert.equal(moves.length, 1);
  const sent = [];
  render(root, view(s, 0), moves, (m) => sent.push(m));
  const cells = findCells(root);
  cells[6 * 10 + 3].click(); // select man
  cells[4 * 10 + 5].click(); // first landing
  assert.equal(sent.length, 0, "sequence not finished yet");
  cells[2 * 10 + 7].click(); // second landing
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].captured, [[5, 4], [3, 6]]);
});
