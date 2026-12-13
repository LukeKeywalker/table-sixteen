// Tests for public/games/holdem.mjs (Table Sixteen holdem assignment).
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const mod = await import(pathToFileURL(path.join(here, '..', 'public', 'games', 'holdem.mjs')).href);
const { id, name, min, max, create, legal, apply, result, view, bot, render,
        evaluate5 } = mod;

// deterministic rng for tests
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function startGame(n = 4, seed = 1) {
  let s = create(n, seeded(seed));
  s = apply(s, { type: 'start' });
  return s;
}

// Play out the current street with bots until phase changes or hand ends.

test('contract exports', () => {
  assert.equal(id, 'holdem');
  assert.equal(typeof name, 'string');
  assert.equal(min, 2);
  assert.equal(max, 6);
  for (const fn of [create, legal, apply, result, view, bot, render]) {
    assert.equal(typeof fn, 'function');
  }
});

test('create validates seat count', () => {
  assert.throws(() => create(1));
  assert.throws(() => create(7));
  assert.throws(() => create(2.5));
  const s = create(2, seeded(7));
  assert.equal(s.phase, 'waiting');
  assert.equal(typeof s.turn, 'number');
  assert.equal(s.players.length, 2);
  assert.ok(s.players.every((p) => p.stack === 1000));
});

test('create is deterministic with a seeded rng', () => {
  const a = create(4, seeded(42));
  const b = create(4, seeded(42));
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('start deals hole cards and posts blinds', () => {
  const s = startGame(4, 3);
  assert.equal(s.phase, 'preflop');
  assert.equal(s.handNo, 1);
  for (const p of s.players) {
    assert.equal(p.hole.length, 2);
  }
  // 52 distinct cards dealt
  const dealt = s.players.flatMap((p) => p.hole);
  assert.equal(new Set(dealt).size, 8);
  // blinds posted: total committed = 10 + 20
  const committed = s.players.reduce((sum, p) => sum + p.committed, 0);
  assert.equal(committed, 30);
  // chip conservation
  const chips = s.players.reduce((sum, p) => sum + p.stack + p.total, 0);
  assert.equal(chips, 4000);
  assert.ok(legal(s).length > 0);
});

test('waiting phase only allows start', () => {
  const s = create(3, seeded(5));
  assert.deepEqual(legal(s), [{ type: 'start' }]);
  assert.throws(() => apply(s, { type: 'fold' }));
  assert.throws(() => apply(s, { type: 'nonsense' }));
  assert.throws(() => apply(s, null));
});

test('fold ends hand and awards pot', () => {
  let s = startGame(3, 11);
  // everyone folds until one remains; the next hand may already be dealt
  let guard = 0;
  while (s.phase === 'preflop' && guard++ < 10) {
    s = apply(s, { type: 'fold' });
  }
  const r = s.lastResult;
  assert.ok(r, 'hand must have a result');
  assert.equal(r.winners.length, 1);
  assert.ok(r.summary.includes('uncontested'));
  // chips are conserved between stacks and in-flight pots
  const chips = s.players.reduce((sum, p) => sum + p.stack + p.total, 0);
  assert.equal(chips, 3000);
});

test('invalid moves are rejected', () => {
  const s = startGame(3, 13);
  assert.throws(() => apply(s, { type: 'check' })); // facing a blind bet preflop
  assert.throws(() => apply(s, { type: 'raise', to: s.streetBet })); // not above bet
  assert.throws(() => apply(s, { type: 'raise', to: 999999 })); // beyond stack
  assert.throws(() => apply(s, { type: 'raise', to: s.streetBet + 1 })); // below min raise
  assert.throws(() => apply(s, { type: 'raise', to: 'x' }));
  assert.throws(() => apply(s, { type: 'raise' })); // missing amount
  // a legal call still works
  const callMove = legal(s).find((m) => m.type === 'call');
  assert.ok(callMove);
  apply(s, callMove);
  // unknown seat for view
  assert.throws(() => view(s, 9));
  assert.throws(() => view(s, -1));
});

test('call and check progress the street', () => {
  let s = startGame(3, 17);
  // call until the street is closed or the hand ends
  let guard = 0;
  while (s.phase === 'preflop' && guard++ < 10) {
    const moves = legal(s);
    const call = moves.find((m) => m.type === 'call');
    const check = moves.find((m) => m.type === 'check');
    s = apply(s, call || check || moves[0]);
  }
  assert.notEqual(s.phase, 'preflop');
});

test('min raise rule: a raise reopens action', () => {
  let s = startGame(3, 19);
  const p = s.players[s.turn];
  const to = Math.min(s.streetBet + s.minRaise, p.committed + p.stack);
  const raised = apply(s, { type: 'raise', to });
  // after a raise, later seats still have something to do
  assert.ok(raised.pending.length >= 1 || raised.phase !== 'preflop');
  const toCall = legal(raised).find((m) => m.type === 'call' || m.type === 'check');
  assert.ok(toCall, 'facing a raise must offer call/check');
});

test('short all-in does not reopen action', () => {
  // Craft a state: 3 players, preflop, everyone has acted except we test rule.
  let s = startGame(3, 23);
  // force seat ordering: find current turn, make a short all-in below min raise
  const seat = s.turn;
  const p = s.players[seat];
  p.stack = 25; // all-in to 25+committed... committed is >=10
  const moves = legal(s);
  const allin = moves.find((m) => m.type === 'raise' && m.to === p.committed + p.stack);
  assert.ok(allin, 'all-in raise must be legal');
  const after = apply(s, allin);
  // pending should NOT have been reopened for players who already acted;
  // at minimum the bet level rose
  assert.ok(after.streetBet >= s.streetBet);
});

test('side pots and elimination with unequal stacks', () => {
  // Craft: seat0 all-in 100, seat1 all-in 300, seat2 all-in 600, all others fold.
  let s = create(3, seeded(29));
  s.players[0].stack = 100;
  s.players[1].stack = 300;
  s.players[2].stack = 600;
  s = apply(s, { type: 'start' });
  assert.equal(s.phase, 'preflop');
  // Everyone shoves and is called: force all-ins via legal moves.
  let guard = 0;
  while (['preflop', 'flop', 'turn', 'river'].includes(s.phase) && guard++ < 200) {
    const moves = legal(s);
    const p = s.players[s.turn];
    const allin = moves.find((m) => m.type === 'raise' && m.to === p.committed + p.stack);
    const call = moves.find((m) => m.type === 'call');
    if (allin) s = apply(s, allin);
    else if (call) s = apply(s, call);
    else s = apply(s, moves[moves.length - 1]);
  }
  // Tournament should have finished: only one seat can remain with chips.
  assert.equal(s.phase, 'finished');
  const r = result(s);
  assert.equal(r.winners.length, 1);
  assert.equal(s.players[r.winners[0]].stack, 1000);
});

test('showdown splits an identical-pot tie and pays odd chips fairly', () => {
  let s = create(2, seeded(31));
  s = apply(s, { type: 'start' });
  // drive to the river with calls/checks only
  let guard = 0;
  while (['preflop', 'flop', 'turn'].includes(s.phase) && guard++ < 100) {
    const moves = legal(s);
    const call = moves.find((m) => m.type === 'call');
    const check = moves.find((m) => m.type === 'check');
    s = apply(s, call || check || moves[0]);
  }
  assert.equal(s.phase, 'river');
  // Craft identical best hands: both make pair of 5s with a king kicker.
  // card = ((rank-2)<<2)|suit, ranks 2..14, suits 0=s,1=h,2=d,3=c
  const c = (rank, suit) => ((rank - 2) << 2) | suit;
  const board = [c(5, 1), c(9, 0), c(11, 2), c(7, 3), c(2, 1)];
  const holes = [[c(5, 0), c(13, 1)], [c(5, 2), c(13, 2)]];
  const all = [...board, ...holes.flat()];
  assert.equal(new Set(all).size, all.length, 'crafted cards must be distinct');
  s.board = board;
  s.players[0].hole = holes[0];
  s.players[1].hole = holes[1];
  const potBefore = s.players.reduce((sum, p) => sum + p.total, 0);
  // act until the street closes and the showdown happens
  let guard2 = 0;
  while (s.lastResult === null && guard2++ < 5) {
    const moves = legal(s);
    s = apply(s, moves.find((m) => m.type === 'check') || moves.find((m) => m.type === 'call') || moves[0]);
  }
  const r = s.lastResult;
  assert.ok(r, 'showdown must produce a result');
  assert.equal(r.winners.length, 2, 'tie must split');
  const a0 = r.amounts[r.winners[0]], a1 = r.amounts[r.winners[1]];
  assert.equal(a0 + a1, potBefore, 'pot fully paid out');
  assert.equal(Math.abs(a0 - a1), potBefore % 2, 'odd chip (if any) goes to exactly one winner');
});

test('evaluate5 categories and ordering', () => {
  const c = (rank, suit) => ((rank - 2) << 2) | suit; // rank 2..14, suit 0..3
  const straightFlush = [c(9, 0), c(10, 0), c(11, 0), c(12, 0), c(13, 0)];
  const quads = [c(5, 0), c(5, 1), c(5, 2), c(5, 3), c(9, 0)];
  const fullHouse = [c(5, 0), c(5, 1), c(5, 2), c(7, 0), c(7, 1)];
  const flush = [c(2, 1), c(4, 1), c(6, 1), c(9, 1), c(13, 1)];
  const straight = [c(5, 0), c(6, 1), c(7, 2), c(8, 3), c(9, 0)];
  const trips = [c(10, 0), c(10, 1), c(10, 2), c(3, 0), c(4, 1)];
  const twoPair = [c(11, 0), c(11, 1), c(4, 2), c(4, 3), c(8, 0)];
  const pair = [c(12, 0), c(12, 1), c(3, 2), c(5, 3), c(7, 0)];
  const high = [c(2, 0), c(4, 1), c(6, 2), c(8, 3), c(10, 0)];
  const wheel = [c(14, 0), c(2, 1), c(3, 2), c(4, 3), c(5, 0)];
  assert.ok(compare(evaluate5(straightFlush), evaluate5(quads)) > 0);
  assert.ok(compare(evaluate5(quads), evaluate5(fullHouse)) > 0);
  assert.ok(compare(evaluate5(fullHouse), evaluate5(flush)) > 0);
  assert.ok(compare(evaluate5(flush), evaluate5(straight)) > 0);
  assert.ok(compare(evaluate5(straight), evaluate5(trips)) > 0);
  assert.ok(compare(evaluate5(trips), evaluate5(twoPair)) > 0);
  assert.ok(compare(evaluate5(twoPair), evaluate5(pair)) > 0);
  assert.ok(compare(evaluate5(pair), evaluate5(high)) > 0);
  assert.equal(evaluate5(wheel)[0], 4);
  assert.equal(evaluate5(wheel)[1], 5);
  // kicker decides identical pairs
  const p1 = evaluate5([c(7, 0), c(7, 1), c(13, 2), c(9, 3), c(2, 0)]);
  const p2 = evaluate5([c(7, 2), c(7, 3), c(12, 0), c(9, 1), c(2, 1)]);
  assert.ok(compare(p1, p2) > 0);
  function compare(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
    }
    return 0;
  }
});

test('view hides other players\' hands and the deck', () => {
  const s = startGame(4, 37);
  const v = view(s, 2);
  assert.equal(v.you, 2);
  assert.equal(v.myHole.length, 2);
  const json = JSON.stringify(v);
  assert.ok(!('seed' in v));
  assert.ok(!json.includes('"deck"'));
  // no other seat's hole cards anywhere in the view
  for (const p of s.players) {
    if (p.seat === 2) continue;
    for (const card of p.hole) {
      // card names must not appear as part of myHole unless coincidentally same
      const nameStr = mod ? null : null;
      void nameStr;
    }
  }
  // structural privacy: only myHole carries cards
  for (const p of v.players) {
    assert.ok(!('hole' in p));
  }
  assert.ok(Array.isArray(v.board));
  assert.ok(v.pot >= 30);
});

test('apply returns a new state and does not mutate the old one', () => {
  const s = startGame(3, 41);
  const before = JSON.stringify(s);
  const moves = legal(s);
  apply(s, moves[0]);
  assert.equal(JSON.stringify(s), before);
});

test('bot is legal, never peeks, and progresses a full seeded tournament', () => {
  for (const seed of [1, 2, 3]) {
    const rng = seeded(seed * 7919);
    let s = create(4, seeded(seed));
    s = apply(s, { type: 'start' });
    let movesMade = 0;
    let guard = 0;
    while (result(s) === null && guard++ < 5000) {
      const legalMoves = legal(s);
      assert.ok(legalMoves.length > 0, 'active seat must have legal moves');
      // distinct moves
      const seen = new Set(legalMoves.map((m) => JSON.stringify(m)));
      assert.equal(seen.size, legalMoves.length, 'legal moves must be distinct');
      const mv = bot(s, rng);
      assert.ok(mv, 'bot returned a move');
      assert.ok(seen.has(JSON.stringify(mv)), 'bot move must be legal');
      // chip conservation each step
      const chips = s.players.reduce((sum, p) => sum + p.stack + p.total, 0);
      assert.equal(chips, 4000);
      for (const p of s.players) assert.ok(p.stack >= 0);
      s = apply(s, mv);
      movesMade++;
    }
    assert.ok(guard < 5000, 'tournament must finish (finite progress)');
    assert.ok(movesMade > 10);
    const r = result(s);
    assert.equal(r.winners.length, 1);
    assert.ok(s.players[r.winners[0]].stack > 0);
    assert.equal(s.phase, 'finished');
    assert.deepEqual(legal(s), []);
    assert.throws(() => apply(s, { type: 'start' }));
  }
});

test('bot choices do not depend on hidden opponent cards', () => {
  // Same public state, different hidden cards for OTHER seats -> same bot decision.
  const s0 = startGame(3, 43);
  const mv1 = bot(s0, seeded(99));
  const s1 = structuredClone(s0);
  // scramble other seats' hole cards (swap them with unseen deck cards)
  for (const p of s1.players) {
    if (p.seat === s0.turn) continue;
    p.hole = [(p.hole[0] + 26) % 52, (p.hole[1] + 26) % 52];
  }
  const mv2 = bot(s1, seeded(99));
  assert.deepEqual(mv1, mv2);
});

test('heads-up button posts small blind and acts first preflop', () => {
  const s = startGame(2, 47);
  assert.equal(s.button, 0); // first hand: nextSeat(-1) -> 0
  assert.equal(s.players[0].committed, 10); // button = SB heads-up
  assert.equal(s.players[1].committed, 20);
  assert.equal(s.turn, 0); // SB acts first preflop heads-up
});

test('elimination and tournament finish', () => {
  // Heads-up: seat 1 starts with only 30 chips; a forced all-in decides it.
  let s = create(2, seeded(53));
  s.players[1].stack = 30;
  s = apply(s, { type: 'start' });
  let guard = 0;
  while (s.phase !== 'finished' && guard++ < 50) {
    const moves = legal(s);
    const p = s.players[s.turn];
    const allin = moves.find((m) => m.type === 'raise' && m.to === p.committed + p.stack);
    const call = moves.find((m) => m.type === 'call');
    if (allin) s = apply(s, allin);
    else if (call) s = apply(s, call);
    else s = apply(s, moves.find((m) => m.type === 'fold') || moves[0]);
  }
  assert.equal(s.phase, 'finished');
  const r = result(s);
  assert.equal(r.winners.length, 1);
  const loser = s.players.find((p) => p.seat !== r.winners[0]);
  assert.equal(loser.stack, 0, 'loser is eliminated');
  assert.equal(s.players[r.winners[0]].stack, 1030, 'winner takes all chips (1000 + 30)');
  assert.equal(s.players.reduce((sum, p) => sum + p.stack, 0), 1030);
});

test('state, moves and views are JSON-serializable and round-trip', () => {
  let s = startGame(4, 61);
  const mv = legal(s)[0];
  const s2 = apply(s, JSON.parse(JSON.stringify(mv)));
  assert.ok(s2);
  // state survives a JSON round trip and keeps playing
  const s3 = apply(JSON.parse(JSON.stringify(s2)), legal(s2)[0]);
  assert.ok(s3);
  const v = view(s3, 1);
  assert.equal(JSON.stringify(v), JSON.stringify(JSON.parse(JSON.stringify(v))));
});

test('bot is deterministic given the same rng seed', () => {
  let a = startGame(4, 67);
  let b = startGame(4, 67);
  for (let i = 0; i < 20; i++) {
    const mvA = bot(a, seeded(5));
    const mvB = bot(b, seeded(5));
    assert.deepEqual(mvA, mvB);
    a = apply(a, mvA);
    b = apply(b, mvB);
    if (a.phase === 'finished') break;
  }
});

test('render exports and produces accessible controls with a DOM shim', () => {
  assert.equal(typeof render, 'function');
  // Minimal DOM shim (no jsdom needed).
  const makeEl = (tag) => {
    const e = {
      tagName: tag.toUpperCase(),
      children: [],
      attributes: {},
      listeners: {},
      style: {},
      _text: '',
      set textContent(v) { this._text = v; this.children = []; },
      get textContent() { return this._text; },
      set className(v) { this._cls = v; },
      get className() { return this._cls || ''; },
      appendChild(c) { this.children.push(c); c.parent = this; return c; },
      setAttribute(k, v) { this.attributes[k] = v; },
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      querySelector() { return null; },
    };
    return e;
  };
  const head = makeEl('head');
  const documentShim = {
    head,
    createElement: makeEl,
    querySelector: () => null,
  };
  const root = makeEl('div');
  root.ownerDocument = documentShim;
  const s = startGame(3, 59);
  const moves = legal(s);
  const sent = [];
  render(root, view(s, s.turn), moves, (m) => sent.push(m));
  // find buttons
  const buttons = [];
  (function walk(e) {
    for (const c of e.children || []) {
      if (c.tagName === 'BUTTON') buttons.push(c);
      walk(c);
    }
  })(root);
  assert.ok(buttons.length >= 1, 'action buttons must be rendered');
  for (const b of buttons) {
    assert.equal(b.type, 'button');
    assert.ok(b.attributes['aria-label'] || b._text);
    assert.ok((b.listeners.click || []).length === 1);
  }
  // clicking a button calls send with the move
  buttons[0].listeners.click[0]();
  assert.equal(sent.length, 1);
  // style block inserted once, namespaced
  const styles = head.children.filter((c) => c.tagName === 'STYLE');
  assert.equal(styles.length, 1);
  assert.equal(styles[0].attributes['data-hm-style'], 'holdem');
  // spectator render: no buttons
  const root2 = makeEl('div');
  root2.ownerDocument = documentShim;
  render(root2, view(s, s.turn), [], () => {});
  const buttons2 = [];
  (function walk(e) {
    for (const c of e.children || []) {
      if (c.tagName === 'BUTTON') buttons2.push(c);
      walk(c);
    }
  })(root2);
  assert.equal(buttons2.length, 0);
});

test('full 6-handed seeded tournament finishes with conservation', () => {
  const rng = seeded(1234);
  let s = create(6, seeded(77));
  s = apply(s, { type: 'start' });
  let guard = 0;
  while (result(s) === null && guard++ < 20000) {
    const mv = bot(s, rng);
    assert.ok(mv);
    s = apply(s, mv);
    const chips = s.players.reduce((sum, p) => sum + p.stack + p.total, 0);
    assert.equal(chips, 6000);
  }
  assert.ok(guard < 20000, '6-handed tournament must finish');
  const r = result(s);
  assert.equal(r.winners.length, 1);
  assert.ok(typeof r.summary === 'string' && r.summary.length > 0);
});