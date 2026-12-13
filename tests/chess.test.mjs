import test from 'node:test';
import assert from 'node:assert/strict';
import * as game from '../public/games/chess.mjs';

// Helper: run a list of named moves from a state, asserting each is legal.
function play(state, moves) {
  let s = state;
  for (const m of moves) s = game.apply(s, m);
  return s;
}

function perft(state, depth) {
  if (depth === 0) return 1;
  let nodes = 0;
  for (const m of game.legal(state)) {
    nodes += perft(game.apply(state, m), depth - 1);
  }
  return nodes;
}

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const hasMove = (moves, from, to, promo) =>
  moves.some((m) => m.from === from && m.to === to && (promo ? m.promo === promo : !m.promo));

test('contract exports', () => {
  assert.equal(game.id, 'chess');
  assert.equal(typeof game.name, 'string');
  assert.equal(game.min, 2);
  assert.equal(game.max, 2);
  for (const fn of ['create', 'legal', 'apply', 'result', 'view', 'bot', 'render']) {
    assert.equal(typeof game[fn], 'function', `${fn} must be exported`);
  }
});

test('create returns initial state with numeric turn', () => {
  const s = game.create(2);
  assert.equal(s.turn, 0);
  assert.equal(typeof s.turn, 'number');
  assert.equal(s.board.filter(Boolean).length, 32);
  assert.equal(game.result(s), null);
});

test('initial position has exactly 20 distinct legal moves', () => {
  const s = game.create(2);
  const moves = game.legal(s);
  assert.equal(moves.length, 20);
  // distinct as JSON moves
  const seen = new Set(moves.map((m) => JSON.stringify(m)));
  assert.equal(seen.size, 20);
  assert.ok(hasMove(moves, 'e2', 'e4'));
  assert.ok(hasMove(moves, 'd2', 'd4'));
  assert.ok(hasMove(moves, 'g1', 'f3'));
  assert.ok(hasMove(moves, 'a2', 'a4'));
});

test('perft depth 2 and 3 from the initial position', () => {
  const s = game.create(2);
  assert.equal(perft(s, 1), 20);
  assert.equal(perft(s, 2), 400);
  assert.equal(perft(s, 3), 8902);
});

test('perft Kiwipete depth 2 (king-side castle / ep / pins heavy position)', () => {
  const s = game.fromFen('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
  assert.equal(perft(s, 1), 48);
  assert.equal(perft(s, 2), 2039);
});

test('apply returns a NEW state and never mutates the original', () => {
  const s = game.create(2);
  const before = JSON.stringify(s);
  const s2 = game.apply(s, { from: 'e2', to: 'e4' });
  assert.notEqual(s2, s);
  assert.equal(JSON.stringify(s), before, 'original state must be untouched');
  assert.equal(s2.turn, 1);
  assert.equal(s2.ep, 44); // e3
  assert.equal(JSON.parse(JSON.stringify(s2)).turn, 1, 'state is JSON serializable');
});

test('apply rejects illegal, bogus, and out-of-turn moves', () => {
  const s = game.create(2);
  assert.throws(() => game.apply(s, { from: 'e2', to: 'e5' })); // too far
  assert.throws(() => game.apply(s, { from: 'e7', to: 'e5' })); // not your piece
  assert.throws(() => game.apply(s, { from: 'z9', to: 'e5' })); // bad square
  assert.throws(() => game.apply(s, null));
  assert.throws(() => game.apply(s, {}));
  assert.throws(() => game.apply(s, { from: 'a1', to: 'a2' })); // rook boxed in
  // out of turn after a move
  const s2 = game.apply(s, { from: 'e2', to: 'e4' });
  assert.throws(() => game.apply(s2, { from: 'e2', to: 'e5' }));
});

test('double push blocks and capture rules enforced', () => {
  // white pawn e2 cannot pass through the black pawn on e4
  const s = game.fromFen('4k3/8/8/8/4p3/8/4P3/4K3 w - - 0 1');
  const moves = game.legal(s);
  assert.ok(!hasMove(moves, 'e2', 'e4'), 'blocked double push is illegal');
  assert.ok(hasMove(moves, 'e2', 'e3'));
});

test('fool\'s mate ends the game with a winner', () => {
  const s = play(game.create(2), [
    { from: 'f2', to: 'f3' },
    { from: 'e7', to: 'e5' },
    { from: 'g2', to: 'g4' },
    { from: 'd8', to: 'h4' },
  ]);
  const res = game.result(s);
  assert.ok(res, 'game must be over');
  assert.deepEqual(res.winners, [1], 'Black (seat 1) wins');
  assert.match(res.summary, /checkmate/i);
  assert.deepEqual(game.legal(s), [], 'no moves after mate');
  assert.throws(() => game.apply(s, { from: 'a2', to: 'a3' }));
});

test('stalemate is a draw with empty winners', () => {
  const s = game.fromFen('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  const res = game.result(s);
  assert.ok(res);
  assert.deepEqual(res.winners, []);
  assert.match(res.summary, /stalemate/i);
});

test('castling: king-side and queen-side work and are refused when unsafe', () => {
  // clear paths with real opening moves, then castle king-side
  const s = play(game.create(2), [
    { from: 'e2', to: 'e4' }, { from: 'e7', to: 'e5' },
    { from: 'g1', to: 'f3' }, { from: 'b8', to: 'c6' },
    { from: 'f1', to: 'c4' }, { from: 'f8', to: 'c5' },
  ]);
  const moves = game.legal(s);
  assert.ok(hasMove(moves, 'e1', 'g1'), 'O-O should be legal');
  const after = game.apply(s, { from: 'e1', to: 'g1' });
  assert.equal(after.board[62].t, 'k'); // g1 white king
  assert.equal(after.board[61].t, 'r'); // f1 rook
  assert.equal(after.board[60], null);

  // queen-side in a cleared position
  const s2 = play(game.create(2), [
    { from: 'd2', to: 'd4' }, { from: 'd7', to: 'd5' },
    { from: 'b1', to: 'c3' }, { from: 'b8', to: 'c6' },
    { from: 'c1', to: 'f4' }, { from: 'c8', to: 'f5' },
    { from: 'd1', to: 'd2' }, { from: 'd8', to: 'd7' },
  ]);
  assert.ok(hasMove(game.legal(s2), 'e1', 'c1'), 'O-O-O should be legal');
  const after2 = game.apply(s2, { from: 'e1', to: 'c1' });
  assert.equal(after2.board[58].t, 'k'); // c1
  assert.equal(after2.board[59].t, 'r'); // d1

  // cannot castle through an attacked square (black queen covers b1/c1)
  const s3 = game.fromFen('4k3/8/8/8/8/8/2q5/K6R w - - 0 1');
  assert.ok(!hasMove(game.legal(s3), 'a1', 'c1'), 'cannot castle through attack');
  // cannot castle out of check (black rook on e8 checks the white king on e1)
  const s4 = game.fromFen('4r1k1/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  const lm = game.legal(s4);
  assert.ok(!hasMove(lm, 'e1', 'g1') && !hasMove(lm, 'e1', 'c1'), 'cannot castle out of check');
  // rights lost when the rook moves (and only that side's rights)
  const s5base = game.fromFen('4k3/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQ - 0 1');
  assert.ok(hasMove(game.legal(s5base), 'e1', 'g1'));
  assert.ok(hasMove(game.legal(s5base), 'e1', 'c1'));
  const s5 = play(s5base, [
    { from: 'a2', to: 'a3' }, { from: 'h7', to: 'h6' },
    { from: 'a1', to: 'a2' }, { from: 'h6', to: 'h5' },
  ]);
  const lm5 = game.legal(s5);
  assert.ok(!hasMove(lm5, 'e1', 'c1'), 'queen-side rights lost after rook moved');
  assert.ok(hasMove(lm5, 'e1', 'g1'), 'king-side rights kept when only the a-rook moved');
  // rights lost when a rook is captured on its home corner (h8), while the
  // other side's rights survive: Bf8 blocks the check so the capture is quiet
  const s6 = game.fromFen('r3k1b1/8/8/8/8/8/8/R5KR w KQkq - 0 1');
  const s6b = game.apply(s6, { from: 'h1', to: 'h8' }); // Rxh8, not check (Bf8 blocks)
  const lm6 = game.legal(s6b);
  assert.ok(!lm6.some((m) => m.from === 'e8' && m.to === 'g8'), 'black king-side rights lost to corner capture');
  assert.ok(lm6.some((m) => m.from === 'e8' && m.to === 'c8'), 'black queen-side rights kept');
});

test('en passant capture works and removes the passed pawn', () => {
  const s = play(game.create(2), [
    { from: 'e2', to: 'e4' }, { from: 'a7', to: 'a6' },
    { from: 'e4', to: 'e5' }, { from: 'd7', to: 'd5' },
  ]);
  assert.equal(s.ep, 19); // d6
  const moves = game.legal(s);
  assert.ok(hasMove(moves, 'e5', 'd6'), 'en passant must be offered');
  const after = game.apply(s, { from: 'e5', to: 'd6' });
  assert.equal(after.board[19].t, 'p'); // white pawn on d6
  assert.equal(after.board[27], null, 'black d5 pawn removed');
  // ep square is only valid for one move
  const s2 = game.apply(s, { from: 'e5', to: 'd6' });
  assert.equal(s2.ep, null);
});

test('en passant is illegal if it would expose own king (horizontal pin)', () => {
  // White Kb5, pawn e5; black just played d7-d5 (ep target d6) with rook h5
  // behind. Capturing en passant empties rank 5 and exposes the king to the
  // rook, so e5xd6 must not be offered even though it is pseudo-legal.
  const s = game.fromFen('8/8/8/1K1pP2r/8/8/8/8 w - d6 0 2');
  const moves = game.legal(s);
  assert.ok(!hasMove(moves, 'e5', 'd6'), 'pinned en passant must be illegal');
  // sanity: without the rook pin the same capture is legal
  const s2 = game.fromFen('8/8/8/1K1pP6/8/8/8/8 w - d6 0 2');
  assert.ok(hasMove(game.legal(s2), 'e5', 'd6'));
  const after = game.apply(s2, { from: 'e5', to: 'd6' });
  assert.equal(after.board[27], null, 'captured pawn removed');
});

test('promotion offers four choices and applies the chosen piece', () => {
  const s = game.fromFen('8/P6k/8/8/8/8/8/4K3 w - - 0 1');
  const moves = game.legal(s);
  for (const p of ['q', 'r', 'b', 'n']) {
    assert.ok(hasMove(moves, 'a7', 'a8', p), `promo to ${p} offered`);
  }
  assert.ok(!moves.some((m) => m.from === 'a7' && m.to === 'a8' && !m.promo), 'plain push not offered');
  const after = game.apply(s, { from: 'a7', to: 'a8', promo: 'n' });
  assert.equal(after.board[0].t, 'n');
  assert.throws(() => game.apply(s, { from: 'a7', to: 'a8', promo: 'z' }));
  // promotion by capture
  const s2 = game.fromFen('r5k1/1P6/8/8/8/8/8/4K3 w - - 0 1');
  assert.ok(hasMove(game.legal(s2), 'b7', 'a8', 'q'));
  const after2 = game.apply(s2, { from: 'b7', to: 'a8', promo: 'r' });
  assert.equal(after2.board[0].t, 'r');
});

test('insufficient material draws', () => {
  assert.deepEqual(game.result(game.fromFen('4k3/8/8/8/8/8/8/4K3 w - - 0 1')).winners, []);
  const kb = game.result(game.fromFen('4k3/8/8/8/8/8/8/4KB2 w - - 0 1'));
  assert.deepEqual(kb.winners, [], 'K+B vs K is a draw');
  const sameColorBishops = game.fromFen('2b2k2/8/8/8/8/8/8/5B1K1 w - - 0 1');
  // bishops on c8 and f1 share square colour -> insufficient material
  assert.deepEqual(game.result(sameColorBishops).winners, []);
  // K+Q vs K is NOT a draw
  assert.equal(game.result(game.fromFen('4k3/8/8/8/8/8/8/3QK3 w - - 0 1')), null);
});

test('50-move rule draw', () => {
  const s = game.fromFen('4k3/8/8/8/8/8/8/R3K3 w - - 99 80');
  const s2 = game.apply(s, { from: 'a1', to: 'a4' });
  assert.equal(s2.halfmove, 100);
  const res = game.result(s2);
  assert.ok(res);
  assert.deepEqual(res.winners, []);
  assert.match(res.summary, /50-move/i);
  // a pawn move resets the clock
  const s3 = game.fromFen('4k3/8/8/8/8/8/1P6/R3K3 w - - 99 80');
  const s4 = game.apply(s3, { from: 'b2', to: 'b3' });
  assert.equal(game.result(s4), null);
});

test('threefold repetition draw', () => {
  // knights shuttle b1-c3 while the g8-knight shuttles; the start position
  // occurs three times.
  const seq = [
    { from: 'b1', to: 'c3' }, { from: 'g8', to: 'f6' },
    { from: 'c3', to: 'b1' }, { from: 'f6', to: 'g8' },
    { from: 'b1', to: 'c3' }, { from: 'g8', to: 'f6' },
    { from: 'c3', to: 'b1' }, { from: 'f6', to: 'g8' },
  ];
  const s = play(game.create(2), seq);
  const res = game.result(s);
  assert.ok(res, 'repetition should end the game');
  assert.deepEqual(res.winners, []);
  assert.match(res.summary, /repetition/i);
});

test('bot returns a legal move and is deterministic with a seeded rng', () => {
  const rng1 = seeded(42);
  const rng2 = seeded(42);
  const s = game.create(2);
  const m1 = game.bot(s, rng1);
  const m2 = game.bot(s, rng2);
  assert.deepEqual(m1, m2, 'same seed must give same move');
  assert.ok(hasMove(game.legal(s), m1.from, m1.to));
  // also deterministic from a middlegame position
  const mid = play(s, [{ from: 'e2', to: 'e4' }, { from: 'e7', to: 'e5' }, { from: 'g1', to: 'f3' }]);
  assert.deepEqual(game.bot(mid, seeded(7)), game.bot(mid, seeded(7)));
});

test('bot never leaks hidden information and always plays legal moves (seeded progression)', () => {
  const rng = seeded(1234);
  let s = game.create(2);
  for (let ply = 0; ply < 24 && !game.result(s); ply++) {
    const before = JSON.stringify(s);
    const m = game.bot(s, rng);
    assert.ok(m, 'bot must return a move while the game is live');
    assert.ok(hasMove(game.legal(s), m.from, m.to, m.promo), 'bot move must be legal');
    const s2 = game.apply(s, m);
    assert.equal(JSON.stringify(s), before, 'bot must not mutate the given state');
    s = s2;
  }
  assert.ok(s.fullmove > 8, 'game should progress');
});

test('bot makes sensible captures when available', () => {
  // white knight on e4 can take the undefended rook on d6; no other capture
  // exists, so the best move is unique and the bot must find it.
  const s = game.fromFen('4k3/8/3r4/8/4N3/8/8/4K3 w - - 0 1');
  for (const r of [() => 0, () => 0.5, seeded(1)]) {
    const m = game.bot(s, r);
    assert.equal(m.from, 'e4');
    assert.equal(m.to, 'd6', 'bot should grab the hanging rook');
  }
});

test('seeded bot vs bot game terminates with a valid result', () => {
  const rng = seeded(99);
  let s = game.create(2);
  let plies = 0;
  while (!game.result(s) && plies < 400) {
    const m = game.bot(s, rng);
    if (!m) break;
    s = game.apply(s, m);
    plies++;
  }
  const res = game.result(s);
  assert.ok(res, 'game must finish or hit ply cap');
  if (res.winners.length) assert.ok(res.winners.every((w) => w === 0 || w === 1));
  assert.ok(typeof res.summary === 'string');
});

test('random legal game terminates and stays consistent', () => {
  const rng = seeded(555);
  let s = game.create(2);
  let plies = 0;
  while (!game.result(s) && plies < 500) {
    const moves = game.legal(s);
    assert.ok(moves.length > 0);
    const seen = new Set(moves.map((m) => JSON.stringify(m)));
    assert.equal(seen.size, moves.length, 'legal moves must be distinct');
    s = game.apply(s, moves[Math.floor(rng() * moves.length)]);
    plies++;
  }
  assert.ok(game.result(s), 'random game must reach a terminal state');
});

test('view is safe JSON and includes seat identity without private data', () => {
  const s = play(game.create(2), [{ from: 'e2', to: 'e4' }, { from: 'e7', to: 'e5' }]);
  const v0 = game.view(s, 0);
  const v1 = game.view(s, 1);
  assert.equal(v0.seat, 0);
  assert.equal(v1.seat, 1);
  assert.equal(v0.turn, v1.turn);
  assert.equal(Array.isArray(v0.board), true);
  assert.equal(v0.board.length, 64);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(v0)));
});

test('render is a function and module imports without any DOM', () => {
  assert.equal(typeof game.render, 'function');
  assert.equal(typeof globalThis.document, 'undefined', 'no DOM should be needed at import time');
  assert.throws(() => game.render(null, {}, [], () => {}));
});

test('render builds an accessible board with a stub DOM and sends moves', () => {
  class FakeEl {
    constructor(tag) {
      this.tagName = tag;
      this.children = [];
      this.className = '';
      this.attributes = {};
      this.listeners = {};
      this.hidden = false;
      this._text = '';
      this.style = {};
      this.classList = {
        add: (c) => { this.className += ' ' + c; },
        remove: () => {},
      };
    }
    get firstChild() { return this.children[0] || null; }
    appendChild(c) { this.children.push(c); return c; }
    removeChild(c) { this.children = this.children.filter((x) => x !== c); }
    setAttribute(k, v) { this.attributes[k] = v; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    click() { for (const fn of this.listeners.click || []) fn(); }
    set textContent(v) { this._text = String(v); this.children = []; }
    get textContent() { return this._text; }
  }
  const realDoc = globalThis.document;
  globalThis.document = { createElement: (t) => new FakeEl(t) };
  try {
    const s = game.create(2);
    const root = new FakeEl('div');
    const sent = [];
    game.render(root, game.view(s, 0), game.legal(s), (m) => sent.push(m));
    // find board squares: the grid container is the child with role=grid
    const wrap = root.children[1];
    const board = wrap.children.find((c) => c.attributes.role === 'grid');
    assert.ok(board, 'board grid must exist');
    assert.equal(board.children.length, 64, '64 squares');
    for (const sq of board.children) {
      assert.equal(sq.tagName, 'button');
      assert.ok(sq.attributes['aria-label'], 'squares need accessible labels');
    }
    // click e2 (white pawn) then e4: display row for seat 0 is top-down rank 8..1
    const e2 = board.children.find((b) => b.attributes['aria-label'].startsWith('e2'));
    const e4 = board.children.find((b) => b.attributes['aria-label'].startsWith('e4'));
    e2.click();
    e4.click();
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0], { from: 'e2', to: 'e4' });
    // no moves => spectator, clicks send nothing
    const root2 = new FakeEl('div');
    const sent2 = [];
    game.render(root2, game.view(s, 1), [], (m) => sent2.push(m));
    const wrap2 = root2.children[1];
    const board2 = wrap2.children.find((c) => c.attributes.role === 'grid');
    for (const sq of board2.children) sq.click();
    assert.equal(sent2.length, 0);
  } finally {
    globalThis.document = realDoc;
  }
});

test('check detection is reported in view', () => {
  const checked = play(game.create(2), [
    { from: 'f2', to: 'f3' }, { from: 'e7', to: 'e5' },
    { from: 'g2', to: 'g4' }, { from: 'd8', to: 'h4' },
  ]);
  const v = game.view(checked, 0);
  assert.equal(v.check, true, 'mate is a check');
  assert.match(v.status, /checkmate/i);
  // a quiet position reports ongoing
  const quiet = game.view(game.create(2), 0);
  assert.equal(quiet.check, false);
  assert.equal(quiet.status, 'ongoing');
});