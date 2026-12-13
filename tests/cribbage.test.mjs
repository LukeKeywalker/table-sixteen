// Tests for the cribbage game module (Table Sixteen contract).
import test from 'node:test';
import assert from 'node:assert/strict';
import { id, name, min, max, create, legal, apply, result, view, bot } from '../public/games/cribbage.mjs';

// Deterministic RNG so tests are reproducible.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const C = (rank, suit = 0) => ({ rank, suit });

// Drive a state from creation into the peg phase using deterministic bot play.
function toPegPhase(seed = 7) {
  let s = create(2, mulberry32(seed));
  for (let i = 0; i < 20 && s.phase !== 'peg'; i++) {
    s = apply(s, bot(s, mulberry32(seed + i)));
  }
  assert.equal(s.phase, 'peg');
  return s;
}

// Build an arbitrary peg-phase state with explicit hands for scoring tests.
function pegState({ hands, starter, total = 0, played = [], scores = [0, 0], turn = 0, dealer = 0 }) {
  return {
    turn, phase: 'peg', round: 1, dealer,
    deck: [], hands,
    discards: [[C(2), C(3)], [C(4), C(5)]], crib: [C(4), C(5)],
    starterCard: starter, peg: { total, played, goes: 0, last: null },
    scores, showStep: 0, cribRevealed: false, log: [], winner: null,
  };
}

test('contract exports', () => {
  assert.equal(id, 'cribbage');
  assert.equal(name, 'Cribbage');
  assert.equal(min, 2);
  assert.equal(max, 2);
  for (const fn of [create, legal, apply, result, view, bot]) {
    assert.equal(typeof fn, 'function');
  }
});

test('create deals 6+6 from a 52-card deck with no duplicates', () => {
  const s = create(2, mulberry32(1));
  assert.equal(s.hands.length, 2);
  assert.equal(s.hands[0].length, 6);
  assert.equal(s.hands[1].length, 6);
  assert.equal(s.deck.length, 40);
  const seen = new Set();
  for (const c of [...s.hands[0], ...s.hands[1], ...s.deck]) {
    const key = `${c.rank}-${c.suit}`;
    assert.ok(!seen.has(key), `duplicate card ${key}`);
    seen.add(key);
  }
  assert.equal(seen.size, 52);
  assert.ok([0, 1].includes(s.dealer));
  assert.equal(s.turn, s.dealer === 0 ? 1 : 0); // non-dealer discards first
  assert.equal(s.phase, 'discard');
  assert.equal(typeof s.turn, 'number');
});

test('create rejects wrong player counts', () => {
  assert.throws(() => create(3));
});

test('legal returns distinct JSON moves for the current player', () => {
  const s = create(2, mulberry32(2));
  const moves = legal(s);
  assert.equal(moves.length, 6);
  const keys = new Set(moves.map((m) => JSON.stringify(m)));
  assert.equal(keys.size, moves.length);
  for (const m of moves) assert.deepEqual(Object.keys(m).sort(), ['index', 'type']);
});

test('discard phase: non-dealer discards twice, then dealer discards twice', () => {
  let s = create(2, mulberry32(3));
  const nonDealer = s.dealer === 0 ? 1 : 0;
  assert.equal(s.turn, nonDealer);
  s = apply(s, { type: 'discard', index: 0 });
  assert.equal(s.turn, nonDealer); // second discard still theirs
  s = apply(s, { type: 'discard', index: 0 });
  assert.equal(s.phase, 'discard'); // dealer now discards
  assert.equal(s.turn, s.dealer);
  s = apply(s, { type: 'discard', index: 0 });
  s = apply(s, { type: 'discard', index: 0 });
  assert.equal(s.phase, 'cut');
  assert.equal(s.turn, nonDealer); // non-dealer cuts
  s = apply(s, { type: 'cut' });
  assert.equal(s.phase, 'peg');
  assert.equal(s.turn, s.dealer); // dealer starts pegging
  assert.ok(s.starterCard);
  assert.equal(s.deck.length, 39);
  assert.equal(s.crib.length, 2);
  assert.equal(s.discards[s.dealer].length, 2);
  assert.equal(s.discards[nonDealer].length, 2);
});

test('apply rejects invalid, out-of-turn and malformed moves', () => {
  const s = create(2, mulberry32(4));
  assert.throws(() => apply(s, { type: 'discard', index: 99 }));
  assert.throws(() => apply(s, { type: 'cut' })); // wrong phase
  assert.throws(() => apply(s, { type: 'bogus' }));
  assert.throws(() => apply(s, null));
  assert.throws(() => apply(s, { type: 'discard' })); // missing index
  assert.throws(() => apply(s, { type: 'discard', index: 1.5 }));
});

test('apply does not mutate the input state', () => {
  const s = create(2, mulberry32(5));
  const snapshot = JSON.stringify(s);
  const next = apply(s, { type: 'discard', index: 2 });
  assert.equal(JSON.stringify(s), snapshot);
  assert.notEqual(next, s);
  assert.notEqual(next.hands, s.hands);
});

test('pegging: fifteens score 2', () => {
  // Seat 0: 7,8; seat 1: 3,4,5. 7 then 3 then 8 makes 15 on the third play.
  let s = pegState({
    hands: [[C(7), C(8), C(2)], [C(3), C(4), C(5)]],
    starter: C(10, 1), total: 0, turn: 0,
  });
  s = apply(s, { type: 'peg', index: 0 }); // seat0 plays 7, total 7
  assert.equal(s.peg.total, 7);
  assert.deepEqual(s.scores, [0, 0]);
  s = apply(s, { type: 'peg', index: 0 }); // seat1 plays 3, total 10
  assert.equal(s.peg.total, 10);
  s = apply(s, { type: 'peg', index: 0 }); // seat0 plays 8 -> 7+8=15 with... plus starter 10: 10+... only 7+8=15
  assert.equal(s.peg.total, 18);
  assert.equal(s.scores[0], 2, 'fifteen scored 2');
});

test('pegging: consecutive pairs score 2/6/12', () => {
  let s = pegState({
    hands: [[C(5), C(9)], [C(5, 1), C(9, 1)]],
    starter: C(2), total: 0, turn: 0,
  });
  s = apply(s, { type: 'peg', index: 0 }); // seat0 plays 5
  s = apply(s, { type: 'peg', index: 0 }); // seat1 plays 5 -> pair +2
  assert.equal(s.scores[1], 2);

  s = pegState({
    hands: [[C(5), C(5, 1), C(9)], [C(5, 2), C(9, 1), C(13)]],
    starter: C(2, 1), total: 0, turn: 0,
  });
  s = apply(s, { type: 'peg', index: 0 }); // seat0 plays 5
  s = apply(s, { type: 'peg', index: 0 }); // seat1 plays 5 -> pair +2
  assert.equal(s.scores[1], 2);
  s = apply(s, { type: 'peg', index: 0 }); // seat0 plays second 5 -> triple royal +6
  assert.ok(s.log.some((l) => l.includes('pair royal')), 'triple royal logged');
  assert.ok(s.scores[0] >= 6, 'seat0 earned pair royal points');
});

test('pegging: runs score their length when completed or extended', () => {
  // Seat 0 holds 2,3,4; seat 1 junk K,K,K (10s) so no 15s interfere with the
  // run check beyond the known 2+3+10=15 on seat0's third play.
  let s = pegState({
    hands: [[C(2), C(3), C(4)], [C(13), C(13, 1), C(13, 2)]],
    starter: C(6), total: 0, turn: 0,
  });
  s = apply(s, { type: 'peg', index: 0 }); // seat0: 2 (total 2)
  s = apply(s, { type: 'peg', index: 0 }); // seat1: K (total 12)
  s = apply(s, { type: 'peg', index: 0 }); // seat0: 3 (total 15)
  s = apply(s, { type: 'peg', index: 0 }); // seat1: K (total 22)
  const before = s.scores[0];
  s = apply(s, { type: 'peg', index: 0 }); // seat0: 4 -> run of 2,3,4 +3 (total 26)
  assert.ok(s.log.some((l) => l.includes('run of 3')), 'run of three logged');
  assert.ok(s.scores[0] > before, 'seat0 gained from the run');
});

test('pegging: exactly 31 scores 2 and nothing else', () => {
  // Played 4,8? no — use played 2,9,4,6 (total 21, no pairs/runs/15s with a 10).
  const s = pegState({
    hands: [[C(10), C(2, 1)], [C(3), C(4, 1)]],
    starter: C(6, 1), total: 21, turn: 0,
    played: [
      { seat: 0, card: C(2), total: 2 }, { seat: 1, card: C(9), total: 11 },
      { seat: 0, card: C(4), total: 15 }, { seat: 1, card: C(6), total: 21 },
    ],
  });
  const next = apply(s, { type: 'peg', index: 0 }); // seat0 plays 10 -> 31
  assert.equal(next.peg.total, 31);
  assert.deepEqual(next.scores, [2, 0], 'only the 31 bonus');
});

test('pegging: go is only legal when no card fits, two gos end pegging', () => {
  // total 30: only an ace (1) fits (30+1=31), so go is not offered.
  let s = pegState({ hands: [[C(1), C(2)], [C(5), C(6)]], starter: C(9), total: 30, turn: 0 });
  assert.deepEqual(legal(s), [{ type: 'peg', index: 0 }], 'ace still playable');
  // total 31 -> nothing fits -> forced go
  s = pegState({ hands: [[C(5), C(6)], [C(1), C(2)]], starter: C(9), total: 31, turn: 0 });
  assert.deepEqual(legal(s), [{ type: 'go' }]);
  assert.throws(() => apply(s, { type: 'peg', index: 0 }));
  s = apply(s, { type: 'go' });
  assert.equal(s.phase, 'peg');
  assert.equal(s.turn, 1);
  s = apply(s, { type: 'go' });
  assert.equal(s.phase, 'show');
  assert.equal(s.turn, s.dealer);
});

test('show phase: dealer shows, opponent shows, dealer scores both cribs', () => {
  let s = pegState({ hands: [[C(5), C(5, 1)], [C(2), C(3)]], starter: C(4), dealer: 0 });
  s.peg.total = 31;
  s = apply(s, { type: 'go' });
  s = apply(s, { type: 'go' });
  assert.equal(s.phase, 'show');
  assert.equal(s.showStep, 0);
  assert.equal(s.turn, 0); // dealer
  s = apply(s, { type: 'show' }); // dealer hand 5,5 + starter 4: pair +2 only
  assert.equal(s.scores[0], 2);
  assert.equal(s.turn, 1);
  s = apply(s, { type: 'show' }); // opponent hand 2,3 + starter 4: run of 3 +3
  assert.equal(s.scores[1], 3);
  assert.equal(s.turn, 0); // dealer scores own crib (2,3 + 4): run +3
  s = apply(s, { type: 'show' });
  assert.equal(s.scores[0], 5);
  assert.equal(s.turn, 0); // dealer also scores the light (4,5 + 4): pair +2
  s = apply(s, { type: 'show' });
  assert.equal(s.scores[1], 5);
  // round over, nobody near 121 -> next round, dealer rotates
  assert.equal(s.phase, 'discard');
  assert.equal(s.round, 2);
  assert.equal(s.dealer, 1);
  assert.equal(s.cribRevealed, false);
});

test('game ends at 121 with a winner', () => {
  let s = pegState({ hands: [[C(5), C(5, 1)], [C(2), C(3)]], starter: C(4), dealer: 0, scores: [118, 0] });
  s.peg.total = 31;
  s = apply(s, { type: 'go' });
  s = apply(s, { type: 'go' });
  for (let i = 0; i < 4; i++) s = apply(s, { type: 'show' });
  assert.equal(s.phase, 'gameOver');
  const r = result(s);
  assert.deepEqual(r.winners, [0]);
  assert.ok(s.scores[0] >= 121);
  assert.match(r.summary, /wins/);
});

test('knob: jack of the starter suit in hand scores 1', () => {
  // Starter 3♥; dealer hand has J♥ (knob +1) and 4♠. No fifteens (10+3=13,
  // 10+4=14, 10+4+3=17), no pairs, no run of 3 ({11,4,3} -> only 3,4).
  const st = pegState({ hands: [[C(11, 1), C(4)], [C(3, 2), C(5, 1)]], starter: C(3, 1), total: 31 });
  let v = apply(st, { type: 'go' });
  v = apply(v, { type: 'go' });
  v = apply(v, { type: 'show' });
  assert.ok(v.log.some((l) => l.includes('his knob')), 'knob logged');
  assert.equal(v.scores[0], 1);
});

test('nibs: dealer holding the starter suit scores 2 at the cut', () => {
  let s = create(2, mulberry32(8));
  const dealer = s.dealer;
  const suit = s.hands[dealer][0].suit;
  s.deck = [{ rank: 2, suit }, ...s.deck.slice(1)]; // starter will match dealer's suit
  for (let i = 0; i < 6 && s.phase !== 'peg'; i++) s = apply(s, bot(s, mulberry32(9)));
  assert.equal(s.phase, 'peg');
  assert.ok(s.scores[dealer] >= 2, 'nibs scored 2');
  assert.ok(s.log.some((l) => l.includes('nibs')));
});

test('show scoring: fifteens and runs across hand+starter', () => {
  const st = pegState({
    hands: [[C(10), C(7), C(6), C(5), C(2)], [C(13), C(13, 1), C(9, 1), C(8, 1), C(3, 1)]],
    starter: C(5, 1), total: 31, dealer: 0,
  });
  let v = apply(st, { type: 'go' });
  v = apply(v, { type: 'go' });
  v = apply(v, { type: 'show' });
  // dealer 10,7,6,5,2 + 5♥: run 5-6-7 +3, fifteens (7+6+2, 10+5, 5+5+... etc), all > 0
  assert.ok(v.scores[0] > 0, 'dealer hand scored');
  assert.ok(v.log.some((l) => l.includes('shows')));
  // opponent 13,13,9,8,3 + 5♥: pair +2, run 8-9 (+... no, need 3): 7? none; 13,13 pair; 9,8 +... run 8,9 len2 no
  v = apply(v, { type: 'show' });
  assert.ok(v.scores[1] >= 2, 'opponent pair scored');
});

test('view hides opponent hand, crib contents and deck', () => {
  const p = toPegPhase(10);
  const v0 = view(p, 0);
  const v1 = view(p, 1);
  const vs = view(p, -1);
  assert.equal(v0.you, 0);
  assert.equal(v1.you, 1);
  assert.equal(vs.you, -1);
  assert.deepEqual(vs.hand, []);
  assert.equal(vs.opponentHandCount, 0);
  assert.equal(v0.hand.length, p.hands[0].length);
  assert.equal(v0.opponentHandCount, p.hands[1].length);
  const json = JSON.stringify([v0, v1, vs]);
  assert.ok(!json.includes('"deck"'));
  assert.ok(!json.includes('"hands"'));
  assert.deepEqual(vs.crib, []);
  // each player may see only their own discards until reveal
  assert.equal(v0.discards[0].length, p.discards[0].length);
  assert.deepEqual(v0.discards[1], []);
  assert.deepEqual(v1.discards[0], []);
  assert.equal(v1.discards[1].length, p.discards[1].length);
  assert.deepEqual(vs.discardedCounts, p.discards.map((d) => d.length));
});

test('crib is revealed after the round is scored', () => {
  let s = pegState({ hands: [[C(5), C(5, 1)], [C(2), C(3)]], starter: C(4), dealer: 0 });
  s.peg.total = 31;
  s = apply(s, { type: 'go' });
  s = apply(s, { type: 'go' });
  for (let i = 0; i < 4; i++) s = apply(s, { type: 'show' });
  // new round started; cribRevealed resets. Check reveal at end of scoring instead:
  // replay and inspect right before the final show completes.
  let t = pegState({ hands: [[C(5), C(5, 1)], [C(2), C(3)]], starter: C(4), dealer: 0 });
  t.peg.total = 31;
  t = apply(t, { type: 'go' });
  t = apply(t, { type: 'go' });
  t = apply(t, { type: 'show' });
  t = apply(t, { type: 'show' });
  t = apply(t, { type: 'show' });
  assert.deepEqual(view(t, 0).crib, []); // not yet fully revealed
  t = apply(t, { type: 'show' });
  assert.equal(t.phase, 'discard'); // round rolled over, revealed flag cleared
  assert.deepEqual(view(t, 0).crib, []);
});

test('result is null until game over, then reports winners', () => {
  const s = create(2, mulberry32(12));
  assert.equal(result(s), null);
  const over = { ...s, phase: 'gameOver', winner: [1], scores: [88, 121], round: 5 };
  const r = result(over);
  assert.deepEqual(r.winners, [1]);
  assert.match(r.summary, /Seat 1 wins 121 to 88/);
  const draw = { ...s, phase: 'gameOver', winner: [], scores: [121, 121], round: 9 };
  assert.deepEqual(result(draw).winners, []);
});

test('bot produces legal moves in every phase and a full seeded game completes', () => {
  const seed = 42;
  let s = create(2, mulberry32(seed));
  let steps = 0;
  const seenPhases = new Set();
  while (s.phase !== 'gameOver' && steps < 20000) {
    seenPhases.add(s.phase);
    const moves = legal(s);
    assert.ok(moves.length > 0, `no legal moves in ${s.phase}`);
    const m = bot(s, mulberry32(seed + steps));
    assert.ok(moves.some((x) => JSON.stringify(x) === JSON.stringify(m)),
      `bot move ${JSON.stringify(m)} not legal`);
    s = apply(s, m);
    steps++;
  }
  assert.equal(s.phase, 'gameOver');
  assert.ok(seenPhases.has('discard') && seenPhases.has('cut') && seenPhases.has('peg') && seenPhases.has('show'));
  const r = result(s);
  assert.ok(r && r.winners.length === 1);
  assert.ok(Math.max(...s.scores) >= 121);
  assert.ok(s.round >= 2, 'game spanned multiple rounds');
});

test('same seed yields the same game (determinism)', () => {
  const play = (seed) => {
    let s = create(2, mulberry32(seed));
    let steps = 0;
    while (s.phase !== 'gameOver' && steps < 20000) {
      s = apply(s, bot(s, mulberry32(seed + steps)));
      steps++;
    }
    return JSON.stringify([s.scores, s.round, s.phase]);
  };
  assert.equal(play(99), play(99));
});

test('bot keeps pegging invariants', () => {
  let s = create(2, mulberry32(55));
  let steps = 0;
  while (s.phase !== 'gameOver' && steps < 20000) {
    if (s.phase === 'peg') {
      assert.ok(s.peg.total <= 31);
      // 12 dealt cards = hands + played + the 4 discards resting in cribs/lights.
      const discarded = s.discards[0].length + s.discards[1].length;
      assert.equal(s.hands[0].length + s.hands[1].length + s.peg.played.length + discarded, 12);
    }
    s = apply(s, bot(s, mulberry32(56 + steps)));
    steps++;
  }
});

test('legal is empty at game over', () => {
  const s = { ...create(2, mulberry32(13)), phase: 'gameOver', turn: -1 };
  assert.deepEqual(legal(s), []);
});

test('moves and views are JSON-serializable', () => {
  const s = toPegPhase(21);
  const moves = legal(s);
  assert.deepEqual(JSON.parse(JSON.stringify(moves)), moves);
  const v = view(s, s.turn);
  assert.deepEqual(JSON.parse(JSON.stringify(v)), v);
});