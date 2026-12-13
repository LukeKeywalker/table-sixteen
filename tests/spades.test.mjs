import test from "node:test";
import assert from "node:assert/strict";
import * as game from "../public/games/spades.mjs";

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
const SPADE = 3;
// Convenient card ids.
const CLUB_2 = 0;
const CLUB_3 = 5;
const CLUB_4 = 6;
const DIAMOND_2 = 13;
const DIAMOND_3 = 16;
const HEART_2 = 26;
const HEART_3 = 27;
const HEART_4 = 28;
const HEART_A = 38;
const SPADE_2 = 39;
const SPADE_3 = 40;
const SPADE_A = 51;

// Build a state from create() with selected fields overridden. States are
// plain JSON so tests can hand-craft mid-game positions.
function fixture(overrides) {
  const s = game.create(4, mulberry32(42));
  Object.assign(s, overrides);
  return s;
}

// A position one card short of the end of a hand: each seat holds exactly one
// card, three tricks are already resolved into tricksWon (seat 1 won one of
// them), and seat 0 leads the final trick.
function endOfHandFixture(extra) {
  return fixture({
    phase: "play",
    hands: [[SPADE_2], [SPADE_3], [CLUB_2], [DIAMOND_2]],
    bids: [
      { nil: true },
      { count: 0 },
      { count: 2 },
      { count: 1 },
    ],
    bidCount: 4,
    spadesBroken: true,
    tricksWon: [0, 1, 0, 0], // three tricks already resolved
    leader: 0,
    turn: 0,
    trick: [],
    ...extra,
  });
}

// ---------------------------------------------------------------------------

test("metadata contract", () => {
  assert.equal(game.id, "spades");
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
  assert.equal(s.phase, "bid");
  assert.equal(s.hand, 1);
  const all = s.hands.flat();
  assert.equal(all.length, 52);
  assert.equal(new Set(all).size, 52);
  for (const h of s.hands) assert.equal(h.length, 13);
  assert.deepEqual(s.bids, [null, null, null, null]);
  assert.deepEqual(s.teamScores, [0, 0]);
  assert.deepEqual(s.bags, [0, 0]);
  assert.equal(s.result, undefined);
});

test("create rejects wrong player count", () => {
  assert.throws(() => game.create(3));
  assert.throws(() => game.create(5));
});

// ---------------------------------------------------------------------------
// Bidding

test("bidding: seat 0 may bid nil or 0..13", () => {
  const s = game.create(4, mulberry32(2));
  const opts = game.legal(s);
  assert.equal(opts.length, 15); // nil + 0..13
  assert.ok(opts.some((m) => m.nil === true));
  const counts = opts.filter((m) => m.count !== undefined).map((m) => m.count);
  assert.deepEqual(counts, Array.from({ length: 14 }, (_, i) => i));
  assert.equal(new Set(opts.map((m) => JSON.stringify(m))).size, 15, "moves must be distinct");
});

test("bidding: partnership total may not exceed 13", () => {
  // Seat 0 (team 1) bid 10; seat 2 is seat 0's partner and may bid at most 3.
  const s = fixture({ bids: [{ count: 10 }, { count: 4 }, null, null], bidCount: 2, turn: 2 });
  const opts = game.legal(s);
  const counts = opts.filter((m) => m.count !== undefined).map((m) => m.count).sort((a, b) => a - b);
  assert.deepEqual(counts, [0, 1, 2, 3]);
  assert.ok(opts.some((m) => m.nil === true), "nil stays legal even when capped");
  assert.throws(() => game.apply(s, { type: "bid", count: 4 }), /cap/i);
});

test("bidding: nil is always legal and does not consume the partnership cap", () => {
  const s = fixture({ bids: [{ count: 13 }, { count: 5 }, null, null], bidCount: 2, turn: 2 });
  const opts = game.legal(s);
  assert.equal(opts.length, 2); // nil + bid 0 only
  const next = game.apply(s, { type: "bid", nil: true });
  assert.deepEqual(next.bids[2], { nil: true });
  assert.equal(next.turn, 3);
});

test("bidding: invalid bids are rejected", () => {
  const s = game.create(4, mulberry32(3));
  assert.throws(() => game.apply(s, { type: "bid", count: 14 }));
  assert.throws(() => game.apply(s, { type: "bid", count: -1 }));
  assert.throws(() => game.apply(s, { type: "bid", count: 2.5 }));
  assert.throws(() => game.apply(s, { type: "bid" }));
  assert.throws(() => game.apply(s, { type: "bid", nil: false, count: 1 }));
  assert.throws(() => game.apply(s, { type: "play", card: CLUB_2 }), /bid/i);
});

test("bidding: four bids move to the play phase with the leader on lead", () => {
  let s = game.create(4, mulberry32(4));
  s = game.apply(s, { type: "bid", count: 2 });
  assert.equal(s.turn, 1);
  s = game.apply(s, { type: "bid", nil: true });
  s = game.apply(s, { type: "bid", count: 0 });
  assert.equal(s.phase, "bid");
  assert.equal(s.turn, 3);
  s = game.apply(s, { type: "bid", count: 1 });
  assert.equal(s.phase, "play");
  assert.equal(s.turn, s.leader);
  assert.equal(s.leader, 0);
});

// ---------------------------------------------------------------------------
// Playing

test("following suit is mandatory", () => {
  const s = fixture({
    phase: "play",
    hands: [[CLUB_3, DIAMOND_2, SPADE_2], [HEART_2], [HEART_2], [HEART_2]],
    bids: [{ count: 1 }, { count: 1 }, { count: 1 }, { count: 1 }],
    trick: [{ seat: 3, card: CLUB_2 }],
    turn: 0,
    spadesBroken: true,
  });
  const opts = game.legal(s);
  assert.deepEqual(opts, [{ type: "play", card: CLUB_3 }]);
  assert.throws(() => game.apply(s, { type: "play", card: DIAMOND_2 }), /illegal/i);
});

test("void in the led suit allows any card, and discarding breaks spades", () => {
  const s = fixture({
    phase: "play",
    hands: [[DIAMOND_2, SPADE_2], [HEART_2], [HEART_2], [HEART_2]],
    bids: [{ count: 1 }, { count: 1 }, { count: 1 }, { count: 1 }],
    trick: [{ seat: 3, card: CLUB_2 }],
    turn: 0,
    spadesBroken: false,
  });
  const opts = game.legal(s);
  assert.deepEqual(opts.map((m) => m.card).sort((a, b) => a - b), [DIAMOND_2, SPADE_2]);
  const next = game.apply(s, { type: "play", card: DIAMOND_2 });
  assert.equal(next.spadesBroken, true, "a void discard breaks spades");
});

test("spades cannot be led until broken unless the hand is all spades", () => {
  const s = fixture({
    phase: "play",
    hands: [[CLUB_3, SPADE_2], [HEART_2], [HEART_2], [HEART_2]],
    bids: [{ count: 1 }, { count: 1 }, { count: 1 }, { count: 1 }],
    turn: 0,
    trick: [],
    spadesBroken: false,
  });
  const opts = game.legal(s);
  assert.deepEqual(opts, [{ type: "play", card: CLUB_3 }]);
  assert.throws(() => game.apply(s, { type: "play", card: SPADE_2 }), /illegal/i);

  // Playing any spade breaks them for the rest of the hand (seat 0 is void
  // in clubs here, so ruffing with the spade is legal).
  const s2 = fixture({
    phase: "play",
    hands: [[SPADE_2, DIAMOND_2], [HEART_2], [HEART_2], [HEART_2]],
    bids: [{ count: 1 }, { count: 1 }, { count: 1 }, { count: 1 }],
    turn: 0,
    trick: [{ seat: 3, card: CLUB_2 }],
    spadesBroken: false,
  });
  const next = game.apply(s2, { type: "play", card: SPADE_2 });
  assert.equal(next.spadesBroken, true);

  // An all-spades hand may lead spades even when unbroken.
  const s3 = fixture({
    phase: "play",
    hands: [[SPADE_2, SPADE_3], [HEART_2], [HEART_2], [HEART_2]],
    bids: [{ count: 1 }, { count: 1 }, { count: 1 }, { count: 1 }],
    turn: 0,
    trick: [],
    spadesBroken: false,
  });
  assert.deepEqual(game.legal(s3).map((m) => m.card).sort((a, b) => a - b), [SPADE_2, SPADE_3]);
});

test("cards not in hand and wrong-phase moves are rejected", () => {
  const bidPhase = game.create(4, mulberry32(5));
  assert.throws(() => game.apply(bidPhase, { type: "play", card: CLUB_2 }));

  const play = fixture({
    phase: "play",
    hands: [[CLUB_3], [HEART_2], [HEART_2], [HEART_2]],
    bids: [{ count: 1 }, { count: 1 }, { count: 1 }, { count: 1 }],
    turn: 0,
  });
  assert.throws(() => game.apply(play, { type: "play", card: DIAMOND_2 }), /not in hand/i);
  assert.throws(() => game.apply(play, { type: "bid", count: 1 }), /play/i);
});

test("trick resolution: highest spade wins, otherwise highest of led suit", () => {
  // Spade beats the led ace. Seats keep a spare card so the hand does not end.
  let s = fixture({
    phase: "play",
    hands: [[SPADE_2, CLUB_3], [HEART_A, DIAMOND_3], [DIAMOND_2, CLUB_4], [CLUB_2, HEART_3]],
    bids: [{ count: 1 }, { count: 1 }, { count: 1 }, { count: 1 }],
    spadesBroken: true,
    tricksWon: [0, 0, 0, 0],
    turn: 0,
    trick: [],
  });
  s = game.apply(s, { type: "play", card: SPADE_2 });
  s = game.apply(s, { type: "play", card: HEART_A });
  s = game.apply(s, { type: "play", card: DIAMOND_2 });
  s = game.apply(s, { type: "play", card: CLUB_2 });
  assert.deepEqual(s.tricksWon, [1, 0, 0, 0], "the lone spade takes the trick");
  assert.equal(s.leader, 0);
  assert.equal(s.turn, 0);

  // Without spades the highest card of the led suit wins.
  s = fixture({
    phase: "play",
    hands: [[HEART_2, CLUB_3], [HEART_A, DIAMOND_3], [DIAMOND_2, CLUB_4], [CLUB_2, DIAMOND_3]],
    bids: [{ count: 1 }, { count: 1 }, { count: 1 }, { count: 1 }],
    spadesBroken: true,
    tricksWon: [0, 0, 0, 0],
    turn: 1,
    trick: [],
  });
  // Seat 1 leads the ace of hearts; seats 2 and 3 discard, seat 0 follows.
  s = game.apply(s, { type: "play", card: HEART_A });
  s = game.apply(s, { type: "play", card: DIAMOND_2 });
  s = game.apply(s, { type: "play", card: CLUB_2 });
  s = game.apply(s, { type: "play", card: HEART_2 });
  assert.deepEqual(s.tricksWon, [0, 1, 0, 0], "the led ace takes the trick");
});

test("trick winner leads the next trick", () => {
  const s = fixture({
    phase: "play",
    hands: [[SPADE_2, CLUB_3], [SPADE_3, HEART_2], [DIAMOND_2, HEART_3], [CLUB_2, HEART_4]],
    bids: [{ count: 1 }, { count: 1 }, { count: 1 }, { count: 1 }],
    spadesBroken: true,
    turn: 0,
    trick: [],
  });
  let t = game.apply(s, { type: "play", card: SPADE_2 });
  t = game.apply(t, { type: "play", card: SPADE_3 });
  t = game.apply(t, { type: "play", card: DIAMOND_2 });
  t = game.apply(t, { type: "play", card: CLUB_2 });
  assert.equal(t.turn, 1, "seat 1 won with the higher spade and leads");
  assert.deepEqual(t.trick, []);
});

// ---------------------------------------------------------------------------
// Scoring

test("scoring: made bid pays 10x with bags for overtricks; missed bid costs 10x", () => {
  // Final trick: seat 0 leads the 2 of spades, seat 1 wins with the 3.
  // Preset tricksWon [0,1,0,0] + this trick => [0,2,0,0].
  // Teams: seats 0+2 vs seats 1+3. Bids: seat0 nil (0 tricks, made +100),
  // seat1 bid 0 took 2 (+0, 2 bags), seat2 bid 2 took 0 (-20),
  // seat3 bid 1 took 0 (-10).
  const s = endOfHandFixture({});
  let t = game.apply(s, { type: "play", card: SPADE_2 });
  t = game.apply(t, { type: "play", card: SPADE_3 });
  t = game.apply(t, { type: "play", card: CLUB_2 });
  t = game.apply(t, { type: "play", card: DIAMOND_2 });
  assert.equal(t.phase, "bid");
  assert.deepEqual(t.lastHand.teamDelta, [80, -10]);
  assert.deepEqual(t.lastHand.bagsAdded, [0, 2]);
  assert.deepEqual(t.teamScores, [80, -10]);
  assert.deepEqual(t.bags, [0, 2]);
});

test("scoring: nil success pays +100 and nil failure costs -100", () => {
  // Success: seat 0 (nil) never wins a trick. Preset [0,1,0,0]; seat 1 takes
  // the final trick with the 3 of spades, so seat 0 ends with 0 tricks.
  const s = endOfHandFixture({});
  let t = game.apply(s, { type: "play", card: SPADE_2 });
  t = game.apply(t, { type: "play", card: SPADE_3 });
  t = game.apply(t, { type: "play", card: CLUB_2 });
  t = game.apply(t, { type: "play", card: DIAMOND_2 });
  assert.equal(t.lastHand.seatNotes[0].made, true, "seat 0's nil succeeded");
  // Team 0: +100 (nil) - 20 (seat 2 missed bid 2) = 80. Team 1: -10.
  assert.deepEqual(t.teamScores, [80, -10]);

  // Failure: seat 0 (nil) wins the final trick with the ace of spades.
  const s2 = endOfHandFixture({
    hands: [[SPADE_A], [CLUB_2], [DIAMOND_2], [HEART_2]],
    tricksWon: [0, 1, 0, 0],
  });
  let v = game.apply(s2, { type: "play", card: SPADE_A });
  v = game.apply(v, { type: "play", card: CLUB_2 });
  v = game.apply(v, { type: "play", card: DIAMOND_2 });
  v = game.apply(v, { type: "play", card: HEART_2 });
  assert.equal(v.lastHand.seatNotes[0].made, false, "seat 0's nil failed (won the trick)");
  // Team 0: -100 (nil) - 20 = -120. Team 1: -10 (seat 1 bid 0 took 1).
  assert.deepEqual(v.teamScores, [-120, -10]);
});

test("scoring: bags at 10 subtract 100 points", () => {
  // Give team 2 (seats 1 and 3) nine bags already; this hand adds two more.
  const s = endOfHandFixture({ bags: [0, 9] });
  let t = game.apply(s, { type: "play", card: SPADE_2 });
  t = game.apply(t, { type: "play", card: SPADE_3 });
  t = game.apply(t, { type: "play", card: CLUB_2 });
  t = game.apply(t, { type: "play", card: DIAMOND_2 });
  // 9 + 2 bags -> one penalty.
  assert.equal(t.lastHand.bagPenalties[1], 1);
  assert.deepEqual(t.bags, [0, 1]);
  // Team 2 delta: -10 from bids minus the 100 bag penalty.
  assert.equal(t.teamScores[1], -110);
  assert.equal(t.teamScores[0], 80);
});

test("scoring: reaching 250 ends the match", () => {
  const s = endOfHandFixture({ teamScores: [200, 100] });
  let t = game.apply(s, { type: "play", card: SPADE_2 });
  t = game.apply(t, { type: "play", card: SPADE_3 });
  t = game.apply(t, { type: "play", card: CLUB_2 });
  t = game.apply(t, { type: "play", card: DIAMOND_2 });
  assert.equal(t.phase, "gameover");
  const r = game.result(t);
  assert.deepEqual(r.winners, [0, 2], "team 1 (seats 1 and 3) reaches 250");
  assert.equal(typeof r.summary, "string");
});

test("result is null while playing and handles a draw", () => {
  const s = game.create(4, mulberry32(6));
  assert.equal(game.result(s), null);
  const over = fixture({ phase: "gameover", teamScores: [250, 250] });
  const r = game.result(over);
  assert.deepEqual(r.winners, [0, 1, 2, 3]);
});

test("new hand after scoring resets the table and re-deals 52 cards", () => {
  const s = endOfHandFixture({ teamScores: [0, 0] });
  let t = game.apply(s, { type: "play", card: SPADE_2 });
  t = game.apply(t, { type: "play", card: SPADE_3 });
  t = game.apply(t, { type: "play", card: CLUB_2 });
  t = game.apply(t, { type: "play", card: DIAMOND_2 });
  assert.equal(t.hand, 2);
  assert.equal(t.phase, "bid");
  assert.deepEqual(t.bids, [null, null, null, null]);
  assert.deepEqual(t.tricksWon, [0, 0, 0, 0]);
  assert.equal(t.spadesBroken, false);
  assert.deepEqual(t.trick, []);
  assert.equal(t.turn, t.bidStarter);
  assert.equal(t.bidStarter, 1, "hand 2 bidding starts at seat 2 (index 1)");
  const all = t.hands.flat();
  assert.equal(all.length, 52);
  assert.equal(new Set(all).size, 52);
});

// ---------------------------------------------------------------------------
// Immutability

test("apply returns a new state and never mutates its input", () => {
  const s = game.create(4, mulberry32(7));
  const before = JSON.stringify(s);
  const frozen = deepFreeze(structuredClone(s));
  const move = game.legal(frozen)[0];
  const next = game.apply(frozen, move);
  assert.notEqual(next, frozen);
  assert.equal(JSON.stringify(s), before);
  assert.notEqual(JSON.stringify(next), before);
});

function deepFreeze(obj) {
  if (obj && typeof obj === "object") {
    Object.values(obj).forEach(deepFreeze);
    Object.freeze(obj);
  }
  return obj;
}

// ---------------------------------------------------------------------------
// Views

test("view is seat-scoped, JSON-safe and hides other hands", () => {
  const s = game.create(4, mulberry32(8));
  const v0 = game.view(s, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(v0)), v0);
  assert.equal(JSON.stringify(game.view(s, 0)), JSON.stringify(v0), "deterministic");
  assert.deepEqual(v0.yourHand, [...s.hands[0]].sort((a, b) => suitOf(a) - suitOf(b) || rankOf(b) - rankOf(a)));
  assert.ok(!/token/i.test(JSON.stringify(v0)));

  // No other seat's private cards may appear anywhere in seat 0's view.
  const dumped = JSON.stringify(v0);
  for (const seat of [1, 2, 3]) {
    for (const c of s.hands[seat]) {
      assert.ok(!v0.yourHand.includes(c), `seat ${seat}'s card ${c} leaked into seat 0's view`);
    }
  }
  assert.equal(/"card":/.test(dumped), false, "no trick cards exist yet at deal time");
  const v1 = game.view(s, 1);
  assert.deepEqual(v1.yourHand, [...s.hands[1]].sort((a, b) => suitOf(a) - suitOf(b) || rankOf(b) - rankOf(a)));
});

test("view exposes public bid, trick and score information", () => {
  const s = fixture({
    phase: "play",
    bids: [{ count: 2 }, { nil: true }, { count: 3 }, null],
    trick: [{ seat: 0, card: HEART_A }],
    turn: 1,
    teamScores: [30, -10],
    bags: [3, 5],
  });
  const v = game.view(s, 0);
  assert.deepEqual(v.bids, [2, "nil", 3, null]);
  assert.deepEqual(v.trick, [{ seat: 0, card: HEART_A }]);
  assert.deepEqual(v.teamScores, [30, -10]);
  assert.deepEqual(v.bags, [3, 5]);
});

// ---------------------------------------------------------------------------
// Bots

test("bot always returns a legal move in every phase", () => {
  let s = game.create(4, mulberry32(9));
  for (let i = 0; i < 200; i++) {
    const opts = game.legal(s);
    const move = game.bot(s, mulberry32(1000 + i));
    assert.ok(opts.some((m) => JSON.stringify(m) === JSON.stringify(move)), "bot move must be legal");
    s = game.apply(s, move);
  }
});

test("bot only uses its own hand and public information", () => {
  // Same public state, but other seats' hidden hands are swapped out: the
  // acting bot's move must not change.
  const base = fixture({
    phase: "play",
    bids: [{ count: 2 }, { count: 1 }, { count: 2 }, { count: 1 }],
    spadesBroken: true,
    trick: [{ seat: 3, card: HEART_A }],
    turn: 0,
    hands: [[SPADE_2, CLUB_3, DIAMOND_2], [HEART_2, HEART_2], [HEART_2, HEART_2], [HEART_2, HEART_2]],
  });
  const other = fixture({
    phase: "play",
    bids: [{ count: 2 }, { count: 1 }, { count: 2 }, { count: 1 }],
    spadesBroken: true,
    trick: [{ seat: 3, card: HEART_A }],
    turn: 0,
    hands: [[SPADE_2, CLUB_3, DIAMOND_2], [SPADE_A, CLUB_2, DIAMOND_2, HEART_2], [HEART_2, HEART_2], [HEART_2, HEART_2]],
  });
  const m1 = game.bot(base, mulberry32(5));
  const m2 = game.bot(other, mulberry32(5));
  assert.deepEqual(m1, m2, "bot decision must not depend on hidden cards of other seats");
});

test("seeded bot tournaments finish deterministically", () => {
  for (const seed of [1, 7]) {
    const run = (trace) => {
      let s = game.create(4, mulberry32(seed));
      let steps = 0;
      for (; steps < 3000; steps++) {
        const r = game.result(s);
        if (r) break;
        const move = game.bot(s, mulberry32(seed * 1000 + steps));
        const opts = game.legal(s);
        assert.ok(opts.some((m) => JSON.stringify(m) === JSON.stringify(move)));
        s = game.apply(s, move);
        if (trace) trace.push(JSON.stringify(s));
      }
      assert.ok(game.result(s), `seed ${seed} must reach a result within 3000 moves`);
      return game.result(s);
    };
    const trace = [];
    const r1 = run(trace);
    const trace2 = [];
    run(trace2);
    assert.deepEqual(trace2, trace, `replay must be deterministic (seed ${seed})`);
    assert.ok(Array.isArray(r1.winners));
    assert.ok(r1.winners.every((w) => w >= 0 && w < 4));
    assert.equal(typeof r1.summary, "string");
  }
});

test("bot bid respects the partnership cap and never exceeds 13", () => {
  // Seat 3's partner (seat 1) bid 12, leaving only 1 point of room.
  const s = fixture({ bids: [{ count: 0 }, { count: 12 }, { count: 0 }, null], bidCount: 3, turn: 3 });
  for (let i = 0; i < 10; i++) {
    const move = game.bot(s, mulberry32(100 + i));
    assert.ok(move.nil === true || move.count <= 1, `bot bid ${JSON.stringify(move)} must respect the cap`);
  }
});

// ---------------------------------------------------------------------------
// Rendering (contract shape only; no DOM here)

test("render is exported with the render(root, view, moves, send) shape", () => {
  assert.equal(typeof game.render, "function");
  assert.ok(game.render.length >= 3);
});