// Tests for public/games/backgammon.mjs (two-player backgammon, no cube).
// Run: node --test tests/backgammon.test.mjs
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
} from "../public/games/backgammon.mjs";

const BAR = -1;
const OFF = 24;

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

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

// Build a synthetic mid-game state. `board` overrides merge into an empty
// 24-point board; positive counts are seat 0 (Ivory), negative seat 1.
function makeState(over = {}) {
  return {
    turn: 0,
    board: new Array(24).fill(0),
    bar: [0, 0],
    off: [0, 0],
    dice: null,
    seed: 12345,
    turnNo: 1,
    ...over,
  };
}

function withBoard(overrides, over = {}) {
  const board = new Array(24).fill(0);
  for (const [i, v] of Object.entries(overrides)) board[Number(i)] = v;
  return makeState({ board, ...over });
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
    disabled: false,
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
const point = (root, i) =>
  findAll(root, (e) => e.attrs["data-point"] === String(i))[0];

// ---------- contract ----------
test("exports the contract surface", () => {
  assert.equal(id, "backgammon");
  assert.equal(typeof name, "string");
  assert.ok(name.length > 0);
  assert.equal(min, 2);
  assert.equal(max, 2);
  for (const fn of [create, legal, apply, result, view, bot, render])
    assert.equal(typeof fn, "function");
  assert.equal(typeof rules, "string");
  assert.ok(rules.length > 40, "rules are provided inline");
});

test("create rejects other seat counts", () => {
  assert.throws(() => create(1));
  assert.throws(() => create(3));
});

test("exact standard opening layout", () => {
  const st = create(2, mulberry32(1));
  // Ivory (seat 0) moves 24 -> 1: 2 on 24, 5 on 13, 3 on 8, 5 on 6.
  assert.equal(st.board[23], 2); // point 24
  assert.equal(st.board[12], 5); // point 13
  assert.equal(st.board[7], 3); // point 8
  assert.equal(st.board[5], 5); // point 6
  // Onyx (seat 1) is the mirror: 2 on 1, 5 on 12, 3 on 17, 5 on 19.
  assert.equal(st.board[0], -2);
  assert.equal(st.board[11], -5);
  assert.equal(st.board[16], -3);
  assert.equal(st.board[18], -5);
  // Everything else is empty, 15 checkers each, nothing on bar/off.
  for (let i = 0; i < 24; i++) {
    const expected = { 23: 2, 12: 5, 7: 3, 5: 5, 0: -2, 11: -5, 16: -3, 18: -5 }[i] || 0;
    assert.equal(st.board[i], expected, `point ${i + 1}`);
  }
  assert.equal(st.board.reduce((a, v) => a + Math.max(v, 0), 0), 15);
  assert.equal(st.board.reduce((a, v) => a - Math.min(v, 0), 0), 15);
  assert.deepEqual(st.bar, [0, 0]);
  assert.deepEqual(st.off, [0, 0]);
  assert.equal(st.turn, 0);
  assert.equal(st.dice, null);
  assert.equal(result(st), null);
});

// ---------- dice ----------
test("first legal action is the explicit roll", () => {
  const st = create(2, mulberry32(7));
  assert.deepEqual(legal(st), [{ type: "roll" }]);
});

test("roll produces dice in range and is deterministic from the state seed", () => {
  const st = create(2, mulberry32(3));
  const a = apply(st, { type: "roll" });
  const b = apply(st, { type: "roll" });
  assert.deepEqual(a.dice, b.dice, "same seed -> same dice");
  for (const d of a.dice) {
    assert.ok(Number.isInteger(d) && d >= 1 && d <= 6, `die ${d} in range`);
  }
  assert.notEqual(a.seed, st.seed, "seed advances");
  // Rolls differ across seeds (not every pair, but over many).
  const seen = new Set();
  for (let s = 1; s <= 200; s++) {
    const r = apply(create(2, mulberry32(s)), { type: "roll" });
    seen.add(r.dice.join(","));
    assert.ok(r.dice[0] >= 1 && r.dice[0] <= 6 && r.dice[1] >= 1 && r.dice[1] <= 6);
  }
  assert.ok(seen.size > 20, "variety of rolls across seeds");
  assert.ok(seen.has("1,1") || seen.has("6,6"), "doubles are reachable");
});

test("roll cannot be repeated and moves require a roll", () => {
  const st = create(2, mulberry32(3));
  const rolled = apply(st, { type: "roll" });
  assert.throws(() => apply(rolled, { type: "roll" }), /already rolled/i);
  assert.throws(() => apply(st, { type: "move", steps: [{ from: 5, to: 2 }] }), /roll/i);
  assert.throws(() => apply(st, { type: "pass" }), /roll/i);
});

// ---------- move generation rules ----------
test("both dice must be used when possible", () => {
  // Seat 0 has one checker on point 11 (idx 10); dice 2 and 3 are both
  // playable, so every legal sequence uses both dice.
  const st = withBoard({ 10: 3, 15: -2 }, { dice: [2, 3] });
  const moves = legal(st);
  assert.ok(moves.length > 0);
  for (const m of moves) {
    assert.equal(m.type, "move");
    assert.equal(m.steps.length, 2, "both dice used");
  }
});

test("only one die playable: the single-die move is played", () => {
  // Checker on point 11 (idx 10): die 2 lands on idx 8 (blocked by two
  // enemy), die 4 lands on idx 6 (open) but idx 4 is blocked too, so the
  // 2 can never be played. Only the 4 is used, once.
  const st = withBoard({ 10: 1, 8: -2, 4: -2 }, { dice: [4, 2] });
  const moves = legal(st);
  assert.deepEqual(moves, [{ type: "move", steps: [{ from: 10, to: 6 }] }]);
});

test("only the higher die when several single-die options exist", () => {
  // Dice 4 and 2. Die 2 is blocked everywhere (idx 8, 12 and 4 hold two
  // enemy checkers); die 4 offers two independent single-step moves.
  const st = withBoard({ 10: 1, 14: 1, 8: -2, 12: -2, 4: -2 }, { dice: [4, 2] });
  const moves = legal(st);
  assert.ok(moves.length >= 2);
  for (const m of moves) {
    assert.equal(m.steps.length, 1, "only one die playable");
    assert.equal(m.steps[0].to, m.steps[0].from - 4, "the 4 was used");
  }
});

test("doubles allow the value to be played up to four times", () => {
  // Seat 0 checker on point 14 (idx 13) with an open board: 13->10->7->4->1.
  const st = withBoard({ 13: 2 }, { dice: [3, 3] });
  const moves = legal(st);
  const four = moves.filter((m) => m.steps.length === 4);
  assert.ok(four.length >= 1, "a four-step sequence exists");
  const keys = moves.map((m) => JSON.stringify(m));
  assert.equal(new Set(keys).size, keys.length, "legal moves are distinct");
});

test("blocked points cannot be landed on; full block forces a pass", () => {
  // Seat 0 checker on idx 10; dice 3 and 4 both blocked by two enemies.
  const st = withBoard({ 10: 1, 7: -2, 6: -2 }, { dice: [3, 4] });
  assert.deepEqual(legal(st), [{ type: "pass" }]);
  const next = apply(st, { type: "pass" });
  assert.equal(next.turn, 1);
  assert.equal(next.dice, null);
  assert.equal(next.turnNo, st.turnNo + 1);
});

test("pass is rejected when a legal move exists", () => {
  const st = withBoard({ 10: 1 }, { dice: [3, 4] });
  assert.ok(legal(st).some((m) => m.type === "move"));
  assert.throws(() => apply(st, { type: "pass" }));
});

test("landing on a lone enemy checker hits it to the bar", () => {
  const st = withBoard({ 10: 2, 7: -1 }, { dice: [3, 1] });
  const hitMove = legal(st).find(
    (m) => m.steps.some((s) => s.from === 10 && s.to === 7),
  );
  assert.ok(hitMove, "a hitting move is legal (hits are optional)");
  const next = apply(st, hitMove);
  assert.equal(next.bar[1], 1, "the hit checker is on the bar");
  // The hit checker moved on with the remaining die (7 -> 6, idx 7 -> 6).
  assert.ok(next.board[6] > 0, "the sequence continued after the hit");
});

test("a hitting move is not forced when a quiet move exists", () => {
  // idx 10 checker can hit at idx 7, but moving elsewhere is also fine.
  const st = withBoard({ 10: 2, 7: -1 }, { dice: [3, 2] });
  const moves = legal(st);
  const quiet = moves.filter((m) => !m.steps.some((s) => s.to === 7));
  assert.ok(quiet.length > 0, "quiet moves remain legal");
});

test("bar entry is mandatory before any other move", () => {
  // Seat 0 has a checker on the bar and checkers elsewhere. Dice 4 and 2:
  // entry on idx 20 is blocked (two Onyx), idx 22 is open.
  const st = withBoard(
    { 10: 3, 12: 2, 20: -2 },
    { dice: [4, 2], bar: [1, 0] },
  );
  const moves = legal(st);
  assert.ok(moves.length > 0);
  for (const m of moves) {
    assert.equal(m.steps[0].from, BAR, "the bar checker moves first");
    assert.equal(m.steps[0].to, 22, "re-entry inside the opponent home board");
  }
  const next = apply(st, moves[0]);
  assert.equal(next.bar[0], 0, "bar is empty after entry");
});

test("seat 1 re-enters on points 1-6 (indices 0-5)", () => {
  // Onyx on the bar; dice 2 and 5. Entry: die 2 -> idx 1 (open), die 5 ->
  // idx 4 (blocked by two Ivory). Only the 2 can enter.
  const st = withBoard(
    { 4: 2 },
    { turn: 1, dice: [2, 5], bar: [0, 1] },
  );
  const moves = legal(st);
  assert.ok(moves.length > 0);
  for (const m of moves) {
    assert.equal(m.steps[0].from, BAR);
    assert.equal(m.steps[0].to, 1);
  }
});

test("fully blocked bar entry forfeits the turn", () => {
  const st = withBoard(
    { 10: 3, 19: -2, 21: -2 },
    { dice: [5, 3], bar: [1, 0] },
  );
  // Seat 0 enters on idx 24-d: d=5 -> 19 (blocked), d=3 -> 21 (blocked).
  assert.deepEqual(legal(st), [{ type: "pass" }]);
});

// ---------- bearing off ----------
test("bearing off is unavailable while a checker stands outside the home board", () => {
  // 14 on idx 3 and 1 on idx 1 (home), but one checker on idx 10.
  const st = withBoard({ 3: 14, 1: 1, 10: 1 }, { dice: [1, 2] });
  const moves = legal(st);
  assert.ok(moves.length > 0);
  for (const m of moves) {
    for (const s of m.steps) assert.notEqual(s.to, OFF, "no bear-off yet");
  }
});

test("exact die bears off; higher die only with no checker on a higher point", () => {
  // Ivory home: one checker on point 6 (idx 5) and fourteen on point 5
  // (idx 4), one on point 1 (idx 0). Dice 6 and 4.
  // - Die 6 bears off idx 5 exactly.
  // - Die 4 may NOT bear off idx 4 while idx 5 is still occupied, but may
  //   after idx 5 is gone.
  const st = withBoard({ 5: 1, 4: 13, 0: 1 }, { dice: [6, 4] });
  const moves = legal(st);
  const bearsFive = (m) => m.steps.some((s) => s.from === 5 && s.to === OFF);
  const bearsFourFirst = (m) =>
    m.steps[0].from === 4 && m.steps[0].to === OFF;
  assert.ok(moves.every((m) => !bearsFourFirst(m)), "cannot bear off a lower point with a higher die while a higher point is occupied");
  // After bearing off idx 5 with the 6, the 4 may bear off idx 4.
  const seq = moves.find((m) => bearsFive(m) && m.steps.length === 2);
  assert.ok(seq, "6 bears point 6 off, then 4 bears point 5 off");
  // Bearing off idx 4 with the 6 directly is illegal (idx 5 occupied).
  assert.ok(
    !moves.some((m) => m.steps[0].from === 4 && m.steps[0].to === OFF && m.steps.length === 1),
  );
});

test("a die smaller than every point cannot be played while all are home", () => {
  // All 15 Ivory on points 3 and 4 (idx 2 and 3); dice 6 and 5: die 5
  // cannot bear off (no point 5) and cannot move backwards, so only the
  // 6 plays (bearing off point 4 is allowed: no checker on a higher
  // point... point 3 is lower, so the 6 may bear off either).
  const st = withBoard({ 3: 14, 2: 1 }, { dice: [6, 5] });
  const moves = legal(st);
  assert.ok(moves.length > 0);
  for (const m of moves) {
    for (const s of m.steps) assert.equal(s.to, OFF, "only bear-offs are possible");
  }
  // The 6 must be used; sequences use one or two bear-offs with the 6.
  assert.ok(moves.every((m) => m.steps.length >= 1));
});

test("bearing off the fifteenth checker wins", () => {
  // 13 already borne off; the last two sit on points 4 and 2 (idx 3, 1).
  const st = withBoard({ 3: 1, 1: 1 }, { dice: [4, 2], off: [13, 0] });
  const moves = legal(st);
  const win = moves.find(
    (m) =>
      m.steps.length === 2 &&
      m.steps.every((s) => s.to === OFF),
  );
  assert.ok(win, "both checkers bear off with 4 and 2");
  const next = apply(st, win);
  assert.equal(next.off[0], 15);
  const res = result(next);
  assert.ok(res);
  assert.deepEqual(res.winners, [0]);
  assert.equal(typeof res.summary, "string");
  assert.match(res.summary, /Ivory/);
  assert.match(res.summary, /gammon/i, "opponent has not borne off: gammon flavor");
});

test("result is null during play and legal is empty after the game ends", () => {
  const st = create(2, mulberry32(5));
  assert.equal(result(st), null);
  const done = withBoard({ 3: 15 }, {});
  // Simulate a finished state directly.
  const finished = { ...done, off: [15, 0], dice: null };
  assert.equal(result(finished).winners[0], 0);
  assert.deepEqual(legal(finished), []);
});

// ---------- apply purity and validation ----------
test("apply returns a new state and never mutates the input", () => {
  const st = create(2, mulberry32(11));
  const rolled = apply(st, { type: "roll" });
  const moves = legal(rolled);
  const frozen = deepFreeze(structuredClone(rolled));
  const before = JSON.stringify(frozen);
  const next = apply(frozen, moves[0]);
  assert.notEqual(next, frozen);
  assert.equal(JSON.stringify(frozen), before, "input unchanged");
  assert.equal(next.turn, 1 - rolled.turn, "turn passes");
  assert.equal(next.dice, null, "dice reset for the next turn");
  assert.equal(next.turnNo, rolled.turnNo + 1);
});

test("apply rejects malformed and illegal moves", () => {
  const st = withBoard({ 10: 1 }, { dice: [3, 4] });
  assert.throws(() => apply(st, { type: "move", steps: [] }));
  assert.throws(() => apply(st, { type: "move", steps: [{ from: 9, to: 6 }] }), /legal sequences/i); // wrong source
  assert.throws(() => apply(st, { type: "move", steps: [{ from: 10, to: 5 }] }), /legal sequences/i); // 10-5: no die of that value
  assert.throws(() => apply(st, { type: "nonsense" }));
  assert.throws(() => apply(st, null));
  // A one-die move when two dice are playable is illegal.
  const partial = { type: "move", steps: [{ from: 10, to: 7 }] };
  assert.throws(() => apply(st, partial), /legal sequences/i);
});

test("apply on a finished game throws", () => {
  const finished = withBoard({ 3: 15 }, { off: [15, 0] });
  assert.throws(() => apply(finished, { type: "roll" }));
});

// ---------- view ----------
test("view is safe JSON, deterministic, and hides the dice seed", () => {
  const st = create(2, mulberry32(21));
  const rolled = apply(st, { type: "roll" });
  const v0 = view(rolled, 0);
  const v1 = view(rolled, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(v0)), v0);
  assert.deepEqual(JSON.parse(JSON.stringify(v1)), v1);
  assert.equal(JSON.stringify(view(rolled, 0)), JSON.stringify(v0));
  assert.equal(JSON.stringify(view(rolled, 1)), JSON.stringify(v1));
  const json = JSON.stringify(v0) + JSON.stringify(v1);
  assert.ok(!/token/i.test(json), "no tokens");
  assert.ok(!/"seed"/.test(json), "the dice seed is private");
  assert.equal(v0.turn, rolled.turn);
  assert.deepEqual(v0.dice, rolled.dice);
  assert.equal(v0.phase, "move");
  assert.equal(view(st, 0).phase, "roll");
});

// ---------- bot ----------
test("bot returns legal moves and is deterministic given the rng", () => {
  const st = create(2, mulberry32(31));
  const rolled = apply(st, { type: "roll" });
  const keys = legal(rolled).map((m) => JSON.stringify(m));
  const a = bot(rolled, mulberry32(9));
  const b = bot(rolled, mulberry32(9));
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.ok(keys.includes(JSON.stringify(a)));
});

test("seeded bot tournaments are legal, immutable and finite", () => {
  for (const seed of [1, 7, 123]) {
    let state = create(2, mulberry32(seed));
    const trace = [];
    let res = null;
    let steps = 0;
    for (; steps < 3000; steps++) {
      res = result(state);
      if (res) break;
      const moves = legal(state);
      assert.ok(Array.isArray(moves) && moves.length > 0);
      const keys = moves.map((m) => JSON.stringify(m));
      assert.equal(new Set(keys).size, keys.length, "distinct legal moves");
      const move = bot(state, mulberry32(seed * 1000 + steps));
      assert.ok(keys.includes(JSON.stringify(move)), "bot move is legal");
      const frozen = deepFreeze(structuredClone(state));
      const before = JSON.stringify(state);
      const next = apply(frozen, move);
      assert.notEqual(next, frozen);
      assert.equal(JSON.stringify(state), before, "apply is pure");
      trace.push(JSON.stringify(next));
      state = next;
    }
    assert.ok(res, `game finishes within the move cap (seed ${seed})`);
    assert.equal(res.winners.length, 1);
    assert.ok(res.winners[0] === 0 || res.winners[0] === 1);
    assert.equal(typeof res.summary, "string");
    // Deterministic replay with the same seeds.
    let s2 = create(2, mulberry32(seed));
    const trace2 = [];
    let done2 = false;
    for (let i = 0; i < 3000 && !done2; i++) {
      if (result(s2)) {
        done2 = true;
        break;
      }
      s2 = apply(s2, bot(s2, mulberry32(seed * 1000 + i)));
      trace2.push(JSON.stringify(s2));
    }
    assert.deepEqual(trace2, trace, `deterministic replay (seed ${seed})`);
  }
});

test("bot prefers obvious hits over quiet moves", () => {
  // Ivory can hit the lone Onyx checker on idx 7 with the 3 from idx 10,
  // or shuffle quietly elsewhere. The hit should score better.
  const st = withBoard({ 10: 2, 12: 2, 7: -1, 16: -2 }, { dice: [3, 5] });
  const moves = legal(st);
  const hitting = moves.filter((m) => m.steps.some((s) => s.to === 7));
  assert.ok(hitting.length > 0, "a hitting option exists");
  const pick = bot(st, mulberry32(4));
  assert.ok(
    pick.steps.some((s) => s.to === 7),
    `bot chose the hit: ${JSON.stringify(pick)}`,
  );
});

// ---------- render ----------
test("render: roll button submits the roll", () => {
  const doc = makeDoc();
  const root = makeEl("div", doc);
  root.ownerDocument = doc;
  const sent = [];
  const st = create(2, mulberry32(2));
  const v = view(st, 0);
  render(root, v, legal(st), (m) => sent.push(m));
  const roll = byClass(root, "bg-roll")[0];
  assert.ok(roll, "roll button rendered");
  assert.equal(roll.hidden, false);
  roll.dispatch("click");
  assert.deepEqual(sent, [{ type: "roll" }]);
});

test("render: legal move buttons and board clicking both work", () => {
  const doc = makeDoc();
  const root = makeEl("div", doc);
  root.ownerDocument = doc;
  const sent = [];
  const st = withBoard({ 10: 2, 15: -2 }, { dice: [3, 4] });
  const v = view(st, 0);
  const moves = legal(st);
  render(root, v, moves, (m) => sent.push(m));

  // The accessible move list offers every legal move.
  const listButtons = byClass(root, "bg-moves")[0].children;
  assert.equal(listButtons.length, moves.length);
  listButtons[0].dispatch("click");
  assert.deepEqual(sent[0], moves[0]);

  // Board interaction: select the source point, pick a destination, play.
  const src = point(root, 10);
  assert.ok(src, "point 11 element exists");
  src.dispatch("click");
  const dests = byClass(root, "bg-dest");
  assert.ok(dests.length > 0, "destinations highlighted");
  const destPoint = findAll(root, (e) =>
    dests.includes(e) && e.attrs["data-point"] !== undefined,
  )[0];
  destPoint.dispatch("click");
  // Complete the second step if the sequence needs one, then play.
  const play = byClass(root, "bg-actions")[0].children.find(
    (b) => b.textContent === "Play move",
  );
  assert.ok(play, "play button rendered");
  if (play.disabled) {
    // Extend with another legal step if available.
    const src2 = byClass(root, "bg-active")[0];
    if (src2) {
      src2.dispatch("click");
      const dest2 = byClass(root, "bg-dest")[0];
      if (dest2) dest2.dispatch("click");
    }
  }
  if (!play.disabled) {
    play.dispatch("click");
    assert.equal(sent.length, 2, "play submits a move");
    assert.equal(sent[1].type, "move");
    assert.ok(Array.isArray(sent[1].steps));
  }
});

test("render: pass and spectator modes", () => {
  const doc = makeDoc();
  const root = makeEl("div", doc);
  root.ownerDocument = doc;
  const sent = [];
  const st = withBoard({ 10: 1, 7: -2, 6: -2 }, { dice: [3, 4] });
  render(root, view(st, 0), legal(st), (m) => sent.push(m));
  const pass = byClass(root, "bg-actions")[0].children.find(
    (b) => b.textContent === "Pass turn",
  );
  assert.ok(pass && !pass.hidden, "pass button shown when forced");
  pass.dispatch("click");
  assert.deepEqual(sent, [{ type: "pass" }]);

  // Spectator: empty moves, no action buttons visible.
  const root2 = makeEl("div", doc);
  root2.ownerDocument = doc;
  render(root2, view(st, null), [], () => {});
  assert.equal(byClass(root2, "bg-moves")[0].children.length, 0);
  const roll2 = byClass(root2, "bg-roll")[0];
  assert.equal(roll2.hidden, true);
});

test("render: requires a root and a send function", () => {
  const doc = makeDoc();
  const root = makeEl("div", doc);
  root.ownerDocument = doc;
  assert.throws(() => render(null, {}, [], () => {}));
  assert.throws(() => render(root, view(create(2, mulberry32(1)), 0), [], null));
});

test("render: styles are injected once", () => {
  const doc = makeDoc();
  const r1 = makeEl("div", doc);
  r1.ownerDocument = doc;
  render(r1, view(create(2, mulberry32(1)), 0), [], () => {});
  const r2 = makeEl("div", doc);
  r2.ownerDocument = doc;
  render(r2, view(create(2, mulberry32(1)), 0), [], () => {});
  assert.equal(doc.head.children.length, 1, "single style element");
});
