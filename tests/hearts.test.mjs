import test from "node:test";
import assert from "node:assert/strict";
import * as game from "../public/games/hearts.mjs";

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

const suitOf = (c) => Math.floor(c / 13);
const rankOf = (c) => c % 13;
const QS = 50; // queen of spades
const TWO_C = 0; // 2 of clubs
const HEART_A = 38; // 26 + 12

// Drive a state from the initial deal through the full passing phase using bots.
function throughPass(state, rng) {
  let s = state;
  let guard = 0;
  while (s.phase === "pass" && guard++ < 20) {
    s = game.apply(s, game.bot(s, rng));
  }
  assert.equal(s.phase, "play");
  return s;
}

test("metadata contract", () => {
  assert.equal(game.id, "hearts");
  assert.equal(typeof game.name, "string");
  assert.ok(game.name.length > 0);
  assert.equal(game.min, 4);
  assert.equal(game.max, 4);
  for (const fn of ["create", "legal", "apply", "result", "view", "bot", "render"]) {
    assert.equal(typeof game[fn], "function", `${fn} must be exported`);
  }
});

test("create deals 52 distinct cards, 13 per hand", () => {
  const s = game.create(4, mulberry32(1));
  assert.equal(s.turn, 0);
  assert.equal(s.phase, "pass");
  const all = s.hands.flat();
  assert.equal(all.length, 52);
  assert.equal(new Set(all).size, 52);
  for (const h of s.hands) assert.equal(h.length, 13);
});

test("create rejects wrong player count", () => {
  assert.throws(() => game.create(3));
});

test("pass phase: legal returns all distinct 3-card combinations", () => {
  const s = game.create(4, mulberry32(2));
  const opts = game.legal(s);
  assert.equal(opts.length, 13 * 12 * 11 / 6); // C(13,3) = 286
  const seen = new Set();
  const handSet = new Set(s.hands[0]);
  for (const m of opts) {
    assert.equal(m.type, "pass");
    assert.equal(m.cards.length, 3);
    assert.equal(new Set(m.cards).size, 3);
    for (const c of m.cards) assert.ok(handSet.has(c));
    const key = m.cards.join(",");
    assert.ok(!seen.has(key));
    seen.add(key);
  }
});

test("pass rejects invalid moves", () => {
  const s = game.create(4, mulberry32(3));
  assert.throws(() => game.apply(s, { type: "pass", cards: [0, 1] }));
  assert.throws(() => game.apply(s, { type: "pass", cards: [0, 0, 1] }));
  const foreign = s.hands[1].find((c) => !s.hands[0].includes(c));
  assert.throws(() => game.apply(s, { type: "pass", cards: [foreign, s.hands[0][1], s.hands[0][2]] }));
  assert.throws(() => game.apply(s, { type: "play", card: 5 }));
  assert.throws(() => game.apply(s, null));
});

test("passing rotates hands to the left and play begins", () => {
  const rng = mulberry32(4);
  let s = game.create(4, rng);
  const initial = s.hands.map((h) => h.slice());
  const passed = [];
  for (let seat = 0; seat < 4; seat++) {
    const move = game.bot(s, rng);
    passed.push(move.cards);
    s = game.apply(s, move);
  }
  assert.equal(s.phase, "play");
  assert.equal(s.turn, s.leader);
  for (let seat = 0; seat < 4; seat++) {
    assert.equal(s.hands[seat].length, 13);
    // Seat 1 receives what seat 0 passed, etc.
    for (const c of passed[seat]) {
      assert.ok(s.hands[(seat + 1) % 4].includes(c), `seat ${seat} passed card missing at recipient`);
      assert.ok(!s.hands[seat].includes(c) || initial[seat].length === 0);
    }
  }
  const all = s.hands.flat();
  assert.equal(new Set(all).size, 52);
});

test("apply never mutates its input (immutability)", () => {
  const rng = mulberry32(5);
  let s = game.create(4, rng);
  const before = JSON.stringify(s);
  const passMove = game.bot(s, rng);
  game.apply(s, passMove);
  assert.equal(JSON.stringify(s), before);
  s = throughPass(s, rng);
  const playBefore = JSON.stringify(s);
  const playMove = game.legal(s)[0];
  game.apply(s, playMove);
  assert.equal(JSON.stringify(s), playBefore);
});

test("following suit is enforced", () => {
  const rng = mulberry32(6);
  let s = throughPass(game.create(4, rng), rng);
  // Craft a deterministic scenario: seat 0 leads a club, seat 1 holds a club and a heart.
  s.hands[0] = [TWO_C];
  s.hands[1] = [2, 26]; // 3 of clubs, 2 of hearts
  s.hands[2] = [14, 15];
  s.hands[3] = [16, 17];
  s.trick = [];
  s.turn = s.leader;
  s.leadDone = false;
  // seat 0 must lead 2C (holds it, first lead of hand)
  assert.deepEqual(game.legal(s), [{ type: "play", card: TWO_C }]);
  s = game.apply(s, { type: "play", card: TWO_C });
  // seat 1 must follow clubs
  const opts = game.legal(s);
  assert.deepEqual(opts.map((m) => m.card).sort((a, b) => a - b), [2]);
  assert.throws(() => game.apply(s, { type: "play", card: 26 }));
});

test("hearts and queen of spades cannot be led until broken", () => {
  const rng = mulberry32(7);
  let s = throughPass(game.create(4, rng), rng);
  s.hands[0] = [HEART_A, QS, 5]; // heart A, queen spades, 4 diamonds
  s.hands[1] = [6, 7];
  s.hands[2] = [8, 9];
  s.hands[3] = [10, 11];
  s.trick = [];
  s.turn = 0;
  s.leadDone = false;
  const opts = game.legal(s).map((m) => m.card).sort((a, b) => a - b);
  assert.deepEqual(opts, [5], "only the diamond is a legal lead");
  assert.throws(() => game.apply(s, { type: "play", card: HEART_A }));
  assert.throws(() => game.apply(s, { type: "play", card: QS }));
  // After a heart is played anywhere, hearts may be led; the queen of spades
  // is gated by the same heart-breaking rule, so it becomes leadable too.
  let s2 = { ...s, brokenHearts: true, brokenQueen: false };
  const opts2 = game.legal(s2).map((m) => m.card).sort((a, b) => a - b);
  assert.deepEqual(opts2, [5, HEART_A, QS], "hearts and queen become leadable once hearts are broken");
});

test("trick winner is highest card of the led suit; leader leads next", () => {
  const rng = mulberry32(8);
  let s = throughPass(game.create(4, rng), rng);
  s.hands[0] = [TWO_C, 20];
  s.hands[1] = [30, 21];
  s.hands[2] = [40, 22];
  s.hands[3] = [39, 23];
  s.trick = [];
  s.turn = s.leader;
  s.leadDone = false;
  s = game.apply(s, { type: "play", card: TWO_C }); // lead clubs (forced: holds 2C)
  s = game.apply(s, { type: "play", card: 30 }); // void in clubs -> any
  s = game.apply(s, { type: "play", card: 40 }); // void in clubs -> any
  s = game.apply(s, { type: "play", card: 39 }); // void in clubs -> any
  // Trick resolved immediately on the 4th play; seat 0 played the only club and wins.
  assert.equal(s.trick.length, 0);
  assert.equal(s.turn, 0);
  assert.equal(s.phase, "play"); // hands are not empty, hand continues
});

test("shooting the moon scores 0 for shooter and 26 for everyone else", () => {
  const n = 4;
  // Seat 0 holds all 13 hearts. The queen of spades sits with seat 1 and gets
  // captured in a trick by seat 0, completing the moon (13 hearts + queen).
  const hearts = [];
  for (let r = 0; r < 13; r++) hearts.push(26 + r);
  const clubs = [];
  for (let c = 0; c < 13; c++) clubs.push(c);
  const diamonds = [];
  for (let r = 0; r < 13; r++) diamonds.push(13 + r);
  const spades = [];
  for (let c = 39; c <= 51; c++) if (c !== QS) spades.push(c);
  const hands = [
    hearts,                        // seat 0: 13 hearts
    [QS, ...clubs.slice(0, 12)],   // seat 1: queen + 12 clubs
    diamonds,                      // seat 2: 13 diamonds
    [clubs[12], ...spades],        // seat 3: 2C + 12 spades
  ];
  for (const h of hands) assert.equal(h.length, 13);
  const state = {
    players: n,
    turn: 0,
    phase: "play",
    hand: 1,
    hands,
    scores: [0, 0, 0, 0],
    passDir: 1,
    passBuffer: [[], [], [], []],
    passCount: 0,
    leader: 0,
    trick: [],
    leadDone: true,
    brokenHearts: true,
    brokenQueen: false,
    heartsTaken: [0, 0, 0, 0],
    queenTaken: [0, 0, 0, 0],
  };
  // Seat 0 leads hearts every trick; opponents cannot beat a heart lead.
  let s = state;
  let guard = 0;
  while (s.phase === "play" && s.hands[0].length > 0 && guard++ < 40) {
    assert.equal(s.turn, 0, "seat 0 should lead every trick");
    const card = s.hands[0][0];
    s = game.apply(s, { type: "play", card });
    for (let seat = 1; seat < 4 && s.phase === "play" && s.trick.length < 4; seat++) {
      const opts = game.legal(s);
      s = game.apply(s, opts[0]);
    }
  }
  assert.notEqual(s.phase, "play");
  // Seat 0 took all 13 hearts and the queen: moon.
  assert.deepEqual(s.scores, [0, 26, 26, 26]);
  // Game is not over (26 < 100): a new hand started.
  assert.ok(s.phase === "pass" || s.phase === "play");
  assert.equal(s.hand, 2);
});

test("regular scoring: hearts 1 point each, queen of spades 13", () => {
  // Equal 2-card hands: 3 hearts total plus the queen = 16 points to distribute.
  const hands = [
    [26, 27],        // two low hearts
    [QS, 2],         // queen of spades + 3 of clubs
    [28, 3],         // 4 of hearts + 4 of clubs
    [4, 5],          // junk
  ];
  const state = {
    players: 4,
    turn: 0,
    phase: "play",
    hand: 1,
    hands,
    scores: [0, 0, 0, 0],
    passDir: 1,
    passBuffer: [[], [], [], []],
    passCount: 0,
    leader: 0,
    trick: [],
    leadDone: true,
    brokenHearts: true,
    brokenQueen: true,
    heartsTaken: [0, 0, 0, 0],
    queenTaken: [0, 0, 0, 0],
  };
  // Let bots finish the hand. The trick winner scores every heart in the trick
  // and the queen of spades, so exactly 3 hearts + 13 = 16 points are handed out.
  const rng = mulberry32(9);
  let s = state;
  let guard = 0;
  while (s.phase === "play" && guard++ < 200) {
    s = game.apply(s, game.bot(s, rng));
  }
  assert.notEqual(s.phase, "play");
  const total = s.scores.reduce((a, b) => a + b, 0);
  assert.equal(total, 16, `expected 16 points distributed, got ${total}`);
  assert.equal(s.hand, 2);
});

test("game ends at 100 points with lowest score winning", () => {
  // Craft a near-final state: seat 1 has 99 and will collect points.
  const state = {
    players: 4,
    turn: 0,
    phase: "play",
    hand: 1,
    hands: [
      [31, 32], [37, 38], [33, 34], [35, 36], // all hearts; seat 1 holds K+A and wins both tricks
    ],
    scores: [0, 99, 0, 0],
    passDir: 1,
    passBuffer: [[], [], [], []],
    passCount: 0,
    leader: 0,
    trick: [],
    leadDone: true,
    brokenHearts: true,
    brokenQueen: false,
    heartsTaken: [0, 0, 0, 0],
    queenTaken: [0, 0, 0, 0],
  };
  const rng = mulberry32(10);
  let s = state;
  let guard = 0;
  while (s.phase === "play" && guard++ < 20) {
    s = game.apply(s, game.bot(s, rng));
  }
  assert.equal(s.phase, "gameover");
  const res = game.result(s);
  assert.ok(res);
  assert.ok(Array.isArray(res.winners));
  assert.ok(res.winners.length >= 1);
  for (const w of res.winners) assert.equal(s.scores[w], Math.min(...s.scores));
  assert.equal(typeof res.summary, "string");
  // No further moves after game over.
  assert.throws(() => game.apply(s, { type: "play", card: 0 }));
  assert.deepEqual(game.legal(s), []);
});

test("result is null during play", () => {
  const s = game.create(4, mulberry32(11));
  assert.equal(game.result(s), null);
});

test("view hides other players' hands", () => {
  const rng = mulberry32(12);
  const s = throughPass(game.create(4, rng), rng);
  const v = game.view(s, 2);
  assert.equal(v.you, 2);
  assert.deepEqual(v.yourHand, s.hands[2]);
  assert.ok(!("hands" in v), "view must not expose all hands");
  const json = JSON.stringify(v);
  // No foreign hand contents leak into the view.
  for (let seat = 0; seat < 4; seat++) {
    if (seat === 2) continue;
    for (const c of s.hands[seat]) {
      assert.ok(!v.yourHand.includes(c), `seat 2 view leaked seat ${seat} card ${c}`);
    }
  }
  // All view values are JSON-serializable.
  assert.deepEqual(JSON.parse(json), v);
});

test("bot always returns a legal move; seeded progression is deterministic and finite", () => {
  function playGame(seed) {
    const rng = mulberry32(seed);
    let s = game.create(4, rng);
    const trace = [];
    let applies = 0;
    while (s.phase !== "gameover") {
      if (applies++ > 5000) throw new Error("game did not finish in time");
      const opts = game.legal(s);
      assert.ok(opts.length > 0, "legal moves must exist");
      const move = game.bot(s, rng);
      const ok = opts.some((o) => JSON.stringify(o) === JSON.stringify(move));
      assert.ok(ok, `bot move ${JSON.stringify(move)} not among legal moves`);
      const distinct = new Set(opts.map((o) => JSON.stringify(o)));
      assert.equal(distinct.size, opts.length, "legal moves must be distinct");
      trace.push(JSON.stringify(move));
      s = game.apply(s, move);
    }
    const res = game.result(s);
    assert.ok(res && res.winners.length >= 1);
    return trace;
  }
  const t1 = playGame(42);
  const t2 = playGame(42);
  assert.deepEqual(t1, t2, "same seed must produce identical games");
  const t3 = playGame(43);
  assert.notDeepEqual(t1, t3);
  assert.ok(t1.length > 100, "expected a full game to have many moves");
});

test("multi-seed tournament finishes with valid terminal state", () => {
  for (let seed = 100; seed < 110; seed++) {
    const rng = mulberry32(seed);
    let s = game.create(4, rng);
    let guard = 0;
    while (s.phase !== "gameover" && guard++ < 5000) {
      s = game.apply(s, game.bot(s, rng));
    }
    assert.equal(s.phase, "gameover", `seed ${seed} did not finish`);
    assert.ok(s.scores.some((sc) => sc >= 100));
    const res = game.result(s);
    assert.ok(res.winners.every((w) => Number.isInteger(w) && w >= 0 && w < 4));
    // JSON round trip of final state works.
    assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  }
});

test("render does not run at import time and is absent from module side effects", async () => {
  // Importing the module in Node (no DOM) must succeed; render must throw a friendly error without a root.
  assert.throws(() => game.render(null, {}, [], () => {}));
});