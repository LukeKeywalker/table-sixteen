// Chess — standard 2-player chess for the Table Sixteen hub.
// Rules (inline summary):
//  - Standard 8x8 chess. Seat 0 plays White and moves first; seat 1 plays Black.
//  - Legal moves: pawn advances/captures, double pawn pushes set en passant,
//    knight/bishop/rook/queen/king movement, castling (king-side and
//    queen-side; king may not castle out of, through, or into attack, and the
//    path must be empty), pawn promotion to queen/rook/bishop/knight.
//  - A move is legal only if it leaves your own king un attacked (pins handled).
//  - Checkmate: no legal moves while in check, opponent wins.
//  - Stalemate: no legal moves while not in check, draw.
//  - Draws: 50-move rule (100 half-moves without pawn move or capture),
//    threefold repetition, insufficient material (K vs K, K+minor vs K,
//    K+B vs K+B with bishops on same colour squares).
// Moves are plain JSON objects: {from:"e2", to:"e4"} plus optional promo field
// {from:"a7", to:"a8", promo:"q"|"r"|"b"|"n"}. All states are immutable:
// apply() returns a NEW state.

export const id = 'chess';
export const name = 'Chess';
export const min = 2;
export const max = 2;

const FILES = 'abcdefgh';
const VAL = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
const PROMO_TYPES = ['q', 'r', 'b', 'n'];

// Piece-square tables, row 0 = rank 8 (white's perspective).
const PST = {
  p: [
    0, 0, 0, 0, 0, 0, 0, 0,
    50, 50, 50, 50, 50, 50, 50, 50,
    10, 10, 20, 30, 30, 20, 10, 10,
    5, 5, 10, 25, 25, 10, 5, 5,
    0, 0, 0, 20, 20, 0, 0, 0,
    5, -5, -10, 0, 0, -10, -5, 5,
    5, 10, 10, -20, -20, 10, 10, 5,
    0, 0, 0, 0, 0, 0, 0, 0],
  n: [
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20, 0, 0, 0, 0, -20, -40,
    -30, 0, 10, 15, 15, 10, 0, -30,
    -30, 5, 15, 20, 20, 15, 5, -30,
    -30, 0, 15, 20, 20, 15, 0, -30,
    -30, 5, 10, 15, 15, 10, 5, -30,
    -40, -20, 0, 5, 5, 0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50],
  b: [
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 10, 10, 5, 0, -10,
    -10, 5, 5, 10, 10, 5, 5, -10,
    -10, 0, 10, 10, 10, 10, 0, -10,
    -10, 10, 10, 10, 10, 10, 10, -10,
    -10, 5, 0, 0, 0, 0, 5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20],
  r: [
    0, 0, 0, 0, 0, 0, 0, 0,
    5, 10, 10, 10, 10, 10, 10, 5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    0, 0, 0, 5, 5, 0, 0, 0],
  q: [
    -20, -10, -10, -5, -5, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 5, 5, 5, 0, -10,
    -5, 0, 5, 5, 5, 5, 0, -5,
    0, 0, 5, 5, 5, 5, 0, -5,
    -10, 5, 5, 5, 5, 5, 0, -10,
    -10, 0, 5, 0, 0, 0, 0, -10,
    -20, -10, -10, -5, -5, -10, -10, -20],
  k: [
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
    20, 20, 0, 0, 0, 0, 20, 20,
    20, 30, 10, 0, 0, 10, 30, 20],
};

const GLYPH = { k: '\u265A', q: '\u265B', r: '\u265C', b: '\u265D', n: '\u265E', p: '\u265F' };

// ---- square helpers (index 0 = a8 ... 63 = h1) ----

function sqIndex(sq) {
  const f = FILES.indexOf(sq[0]);
  const r = Number(sq[1]);
  if (f < 0 || !(r >= 1 && r <= 8)) return -1;
  return (8 - r) * 8 + f;
}
function sqName(idx) {
  return FILES[idx % 8] + String(8 - Math.floor(idx / 8));
}

function initialState() {
  const board = new Array(64).fill(null);
  const back = ['r', 'n', 'b', 'q', 'k', 'b', 'n', 'r'];
  for (let c = 0; c < 8; c++) {
    board[c] = { t: back[c], c: 'b' };
    board[8 + c] = { t: 'p', c: 'b' };
    board[48 + c] = { t: 'p', c: 'w' };
    board[56 + c] = { t: back[c], c: 'w' };
  }
  const state = {
    board,
    turn: 0, // seat 0 = White
    castling: { wK: true, wQ: true, bK: true, bQ: true },
    ep: null,
    halfmove: 0,
    fullmove: 1,
    lastMove: null,
    history: [],
  };
  state.history = [keyOf(state)];
  return state;
}

function keyOf(state) {
  let s = '';
  for (let i = 0; i < 64; i++) {
    const p = state.board[i];
    s += p ? (p.c === 'w' ? p.t.toUpperCase() : p.t) : '.';
  }
  const c = state.castling;
  const rights = (c.wK ? 'K' : '') + (c.wQ ? 'Q' : '') + (c.bK ? 'k' : '') + (c.bQ ? 'q' : '');
  return s + '|' + state.turn + '|' + rights + '|' + (state.ep == null ? '-' : state.ep);
}

// ---- attack detection ----

const KNIGHT_D = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING_D = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const ROOK_D = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const BISHOP_D = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

function isAttacked(board, idx, by) {
  if (idx < 0 || idx > 63) return false;
  const r = Math.floor(idx / 8);
  const c = idx % 8;
  // pawns: a by-colour pawn sits one rank "behind" idx relative to its advance
  const pr = r + (by === 'w' ? 1 : -1);
  if (pr >= 0 && pr <= 7) {
    for (const dc of [-1, 1]) {
      const cc = c + dc;
      if (cc < 0 || cc > 7) continue;
      const p = board[pr * 8 + cc];
      if (p && p.c === by && p.t === 'p') return true;
    }
  }
  for (const [dr, dc] of KNIGHT_D) {
    const rr = r + dr, cc = c + dc;
    if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
    const p = board[rr * 8 + cc];
    if (p && p.c === by && p.t === 'n') return true;
  }
  for (const [dr, dc] of KING_D) {
    const rr = r + dr, cc = c + dc;
    if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
    const p = board[rr * 8 + cc];
    if (p && p.c === by && p.t === 'k') return true;
  }
  for (const [dirs, types] of [[ROOK_D, 'rq'], [BISHOP_D, 'bq']]) {
    for (const [dr, dc] of dirs) {
      let rr = r + dr, cc = c + dc;
      while (rr >= 0 && rr <= 7 && cc >= 0 && cc <= 7) {
        const p = board[rr * 8 + cc];
        if (p) {
          if (p.c === by && types.includes(p.t)) return true;
          break;
        }
        rr += dr; cc += dc;
      }
    }
  }
  return false;
}

function kingIndex(board, color) {
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (p && p.t === 'k' && p.c === color) return i;
  }
  return -1;
}

// ---- pseudo-legal move generation (internal moves use square indices) ----

function pseudoMoves(state) {
  const color = state.turn === 0 ? 'w' : 'b';
  const b = state.board;
  const out = [];
  const homeRank = color === 'w' ? 6 : 1; // rank 2 / rank 7
  const promoRank = color === 'w' ? 0 : 7;

  for (let idx = 0; idx < 64; idx++) {
    const p = b[idx];
    if (!p || p.c !== color) continue;
    const r = Math.floor(idx / 8);
    const c = idx % 8;

    if (p.t === 'p') {
      const dir = color === 'w' ? -1 : 1;
      const oneR = r + dir;
      if (oneR >= 0 && oneR <= 7) {
        const one = oneR * 8 + c;
        if (!b[one]) {
          if (oneR === promoRank) {
            for (const promo of PROMO_TYPES) out.push({ from: idx, to: one, promo });
          } else {
            out.push({ from: idx, to: one });
            if (r === homeRank) {
              const two = (r + 2 * dir) * 8 + c;
              if (!b[two]) out.push({ from: idx, to: two });
            }
          }
        }
        for (const dc of [-1, 1]) {
          const cc = c + dc;
          if (cc < 0 || cc > 7) continue;
          const t = oneR * 8 + cc;
          const q = b[t];
          if (q && q.c !== color) {
            if (oneR === promoRank) {
              for (const promo of PROMO_TYPES) out.push({ from: idx, to: t, promo });
            } else {
              out.push({ from: idx, to: t });
            }
          } else if (!q && state.ep === t) {
            out.push({ from: idx, to: t, ep: true });
          }
        }
      }
    } else if (p.t === 'n' || p.t === 'k') {
      const dirs = p.t === 'n' ? KNIGHT_D : KING_D;
      for (const [dr, dc] of dirs) {
        const rr = r + dr, cc = c + dc;
        if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
        const t = rr * 8 + cc;
        const q = b[t];
        if (!q || q.c !== color) out.push({ from: idx, to: t });
      }
      if (p.t === 'k') {
        const opp = color === 'w' ? 'b' : 'w';
        const kSq = color === 'w' ? 60 : 4; // e1 / e8
        if (idx === kSq && !isAttacked(b, kSq, opp)) {
          const rookIdx = color === 'w' ? [63, 56] : [7, 0];
          const side = color === 'w' ? ['wK', 'wQ'] : ['bK', 'bQ'];
          // king-side
          if (state.castling[side[0]] && b[rookIdx[0]] && b[rookIdx[0]].t === 'r' && b[rookIdx[0]].c === color
            && !b[kSq + 1] && !b[kSq + 2]
            && !isAttacked(b, kSq + 1, opp) && !isAttacked(b, kSq + 2, opp)) {
            out.push({ from: idx, to: kSq + 2, castle: 'K' });
          }
          // queen-side
          if (state.castling[side[1]] && b[rookIdx[1]] && b[rookIdx[1]].t === 'r' && b[rookIdx[1]].c === color
            && !b[kSq - 1] && !b[kSq - 2] && !b[kSq - 3]
            && !isAttacked(b, kSq - 1, opp) && !isAttacked(b, kSq - 2, opp)) {
            out.push({ from: idx, to: kSq - 2, castle: 'Q' });
          }
        }
      }
    } else {
      const dirs = p.t === 'r' ? ROOK_D : p.t === 'b' ? BISHOP_D : ROOK_D.concat(BISHOP_D);
      for (const [dr, dc] of dirs) {
        let rr = r + dr, cc = c + dc;
        while (rr >= 0 && rr <= 7 && cc >= 0 && cc <= 7) {
          const t = rr * 8 + cc;
          const q = b[t];
          if (!q) {
            out.push({ from: idx, to: t });
          } else {
            if (q.c !== color) out.push({ from: idx, to: t });
            break;
          }
          rr += dr; cc += dc;
        }
      }
    }
  }
  return out;
}

// Apply an internal (index-based, pre-validated) move. Returns a new state.
function applyInternal(state, m) {
  const b = state.board.slice();
  const color = state.turn === 0 ? 'w' : 'b';
  const piece = b[m.from];
  let half = state.halfmove + 1;
  let ep = null;
  const castling = { ...state.castling };

  if (m.ep) {
    const capIdx = m.to + (color === 'w' ? 8 : -8);
    b[capIdx] = null;
    half = 0;
  } else if (b[m.to]) {
    half = 0;
  }
  if (piece.t === 'p') half = 0;

  // double pawn push sets en passant square
  if (piece.t === 'p' && Math.abs(m.to - m.from) === 16) {
    ep = (m.from + m.to) / 2;
  }

  b[m.to] = piece;
  b[m.from] = null;

  // promotion
  if (piece.t === 'p' && (Math.floor(m.to / 8) === 0 || Math.floor(m.to / 8) === 7)) {
    b[m.to] = { t: m.promo || 'q', c: color };
  }

  // castling: move the rook too
  if (piece.t === 'k' && m.castle) {
    if (m.castle === 'K') {
      b[m.to - 1] = b[m.to + 1];
      b[m.to + 1] = null;
    } else {
      b[m.to + 1] = b[m.to - 2];
      b[m.to - 2] = null;
    }
  }

  // update castling rights
  if (piece.t === 'k') {
    if (color === 'w') { castling.wK = false; castling.wQ = false; }
    else { castling.bK = false; castling.bQ = false; }
  }
  for (const corner of [63, 56, 7, 0]) {
    if (m.from === corner || m.to === corner) {
      if (corner === 63) castling.wK = false;
      if (corner === 56) castling.wQ = false;
      if (corner === 7) castling.bK = false;
      if (corner === 0) castling.bQ = false;
    }
  }

  const ns = {
    board: b,
    turn: 1 - state.turn,
    castling,
    ep,
    halfmove: half,
    fullmove: state.turn === 1 ? state.fullmove + 1 : state.fullmove,
    lastMove: { from: m.from, to: m.to },
    history: state.history,
  };
  ns.history = [...state.history, keyOf(ns)];
  return ns;
}

// Safety-filtered legal moves (internal form). Does NOT consider draw rules.
function legalCore(state) {
  const color = state.turn === 0 ? 'w' : 'b';
  const opp = color === 'w' ? 'b' : 'w';
  const kIdx = kingIndex(state.board, color);
  const out = [];
  for (const m of pseudoMoves(state)) {
    if (m.castle) { out.push(m); continue; } // attacks already checked at generation
    const next = applyInternal(state, m);
    if (!isAttacked(next.board, kingIndex(next.board, color), opp)) out.push(m);
  }
  return out;
}

function inCheck(state) {
  const color = state.turn === 0 ? 'w' : 'b';
  const opp = color === 'w' ? 'b' : 'w';
  return isAttacked(state.board, kingIndex(state.board, color), opp);
}

// ---- draws ----

function insufficientMaterial(board) {
  const minors = [];
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p || p.t === 'k') continue;
    if (p.t === 'p' || p.t === 'r' || p.t === 'q') return false;
    minors.push({ p, idx: i });
  }
  if (minors.length <= 1) return true; // K vs K or K+minor vs K
  if (minors.length === 2) {
    const [a, b] = minors;
    if (a.p.t === 'b' && b.p.t === 'b' && a.p.c !== b.p.c) {
      const colorA = (Math.floor(a.idx / 8) + (a.idx % 8)) % 2;
      const colorB = (Math.floor(b.idx / 8) + (b.idx % 8)) % 2;
      if (colorA === colorB) return true; // same-colour bishops
    }
  }
  return false;
}

function repetitionCount(state) {
  const k = keyOf(state);
  let n = 0;
  for (const h of state.history) if (h === k) n++;
  return n;
}

function resultInternal(state) {
  const moves = legalCore(state);
  const other = state.turn === 0 ? 1 : 0;
  const otherName = state.turn === 0 ? 'Black' : 'White';

  if (moves.length === 0) {
    if (inCheck(state)) {
      return { winners: [other], summary: `Checkmate — ${otherName} wins.` };
    }
    return { winners: [], summary: 'Draw by stalemate.' };
  }
  if (state.halfmove >= 100) {
    return { winners: [], summary: 'Draw by the 50-move rule.' };
  }
  if (repetitionCount(state) >= 3) {
    return { winners: [], summary: 'Draw by threefold repetition.' };
  }
  if (insufficientMaterial(state.board)) {
    return { winners: [], summary: 'Draw by insufficient material.' };
  }
  return null;
}

// ---- public API ----

export function create(n) {
  if (!(n >= 2)) throw new Error('Chess needs at least 2 players');
  return initialState();
}

function toNamed(m) {
  const out = { from: sqName(m.from), to: sqName(m.to) };
  if (m.promo) out.promo = m.promo;
  return out;
}

function fromNamed(move) {
  if (!move || typeof move !== 'object') throw new Error('move must be an object');
  const from = sqIndex(String(move.from));
  const to = sqIndex(String(move.to));
  if (from < 0 || to < 0) throw new Error('move has invalid square');
  let promo = null;
  if (move.promo != null) {
    promo = String(move.promo).toLowerCase();
    if (!PROMO_TYPES.includes(promo)) throw new Error('invalid promotion piece');
  }
  return { from, to, promo };
}

export function legal(state) {
  if (resultInternal(state)) return [];
  return legalCore(state).map(toNamed);
}

export function apply(state, move) {
  const m = fromNamed(move);
  const chosen = legalCore(state).find(
    (lm) => lm.from === m.from && lm.to === m.to && (lm.promo || null) === (m.promo || null)
  );
  if (!chosen) throw new Error('illegal move');
  return applyInternal(state, chosen);
}

export function result(state) {
  return resultInternal(state);
}

export function view(state, seat) {
  const s = Number(seat);
  const res = resultInternal(state);
  const board = state.board.map((p) => (p ? (p.c === 'w' ? p.t.toUpperCase() : p.t) : null));
  return {
    seat: s,
    board,
    turn: state.turn,
    turnName: state.turn === 0 ? 'white' : 'black',
    check: inCheck(state),
    lastMove: state.lastMove ? { from: sqName(state.lastMove.from), to: sqName(state.lastMove.to) } : null,
    halfmove: state.halfmove,
    fullmove: state.fullmove,
    status: res ? res.summary : (inCheck(state) ? 'check' : 'ongoing'),
  };
}

// ---- bot: alpha-beta negamax (depth 2 + capture quiescence), material +
// piece-square evaluation, rng-based tie breaking among near-equal moves.

function evaluate(state) {
  let score = 0;
  let wBishops = 0, bBishops = 0;
  for (let i = 0; i < 64; i++) {
    const p = state.board[i];
    if (!p) continue;
    const v = VAL[p.t] + PST[p.t][p.c === 'w' ? i : i ^ 56];
    score += p.c === 'w' ? v : -v;
    if (p.t === 'b') { if (p.c === 'w') wBishops++; else bBishops++; }
  }
  if (wBishops >= 2) score += 30;
  if (bBishops >= 2) score -= 30;
  return score;
}

function sideEval(state) {
  const e = evaluate(state);
  return state.turn === 0 ? e : -e;
}

function orderMoves(state, moves) {
  return moves
    .map((m) => {
      let s = 0;
      const victim = state.board[m.to] || (m.ep ? state.board[m.to + (state.turn === 0 ? 8 : -8)] : null);
      if (victim) s += 10 * VAL[victim.t] - VAL[state.board[m.from].t];
      if (m.promo) s += VAL[m.promo];
      return { m, s };
    })
    .sort((a, b) => b.s - a.s)
    .map((x) => x.m);
}

function quiesce(state, alpha, beta, ply) {
  const stand = sideEval(state);
  if (stand >= beta) return beta;
  if (stand > alpha) alpha = stand;
  if (ply >= 8) return stand;
  const caps = orderMoves(state, legalCore(state).filter((m) => m.to !== undefined && (state.board[m.to] || m.ep)));
  let best = stand;
  for (const m of caps) {
    const v = -quiesce(applyInternal(state, m), -beta, -alpha, ply + 1);
    if (v > best) best = v;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

function negamax(state, depth, alpha, beta, ply) {
  if (state.halfmove >= 100 || insufficientMaterial(state.board) || repetitionCount(state) >= 3) return 0;
  const moves = legalCore(state);
  if (moves.length === 0) {
    return inCheck(state) ? -100000 + ply : 0;
  }
  if (depth <= 0) return quiesce(state, alpha, beta, ply);
  let best = -Infinity;
  for (const m of orderMoves(state, moves)) {
    const v = -negamax(applyInternal(state, m), depth - 1, -beta, -alpha, ply + 1);
    if (v > best) best = v;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

export function bot(state, rng = Math.random) {
  const res = resultInternal(state);
  if (res) return null;
  const moves = legalCore(state);
  if (moves.length === 0) return null;
  if (moves.length === 1) return toNamed(moves[0]);

  let best = -Infinity;
  const scored = [];
  for (const m of moves) {
    const v = -negamax(applyInternal(state, m), 1, -Infinity, Infinity, 1);
    scored.push({ m, v });
    if (v > best) best = v;
  }
  // deterministic tie breaking given rng: pick uniformly among moves within
  // 12 centipawns of the best score
  const cands = scored.filter((x) => x.v >= best - 12).map((x) => x.m);
  const pick = cands[Math.floor(rng() * cands.length)];
  return toNamed(pick);
}

// Test helper: build a state from a FEN string (board, turn w/b, castling,
// en passant, halfmove, fullmove). Extra export; not part of the contract.
export function fromFen(fen) {
  const parts = fen.trim().split(/\s+/);
  const [placement, turn, castling = '-', ep = '-', half = '0', full = '1'] = parts;
  const board = new Array(64).fill(null);
  let idx = 0;
  for (const ch of placement) {
    if (ch === '/') continue;
    if (ch >= '1' && ch <= '8') { idx += Number(ch); continue; }
    const lower = ch.toLowerCase();
    board[idx++] = { t: lower, c: ch === lower ? 'b' : 'w' };
  }
  const state = {
    board,
    turn: turn === 'w' ? 0 : 1,
    castling: {
      wK: castling.includes('K'), wQ: castling.includes('Q'),
      bK: castling.includes('k'), bQ: castling.includes('q'),
    },
    ep: ep && ep !== '-' ? sqIndex(ep) : null,
    halfmove: Number(half),
    fullmove: Number(full),
    lastMove: null,
    history: [],
  };
  state.history = [keyOf(state)];
  return state;
}

// ---- DOM rendering (no DOM access at import time) ----

const CSS = `
.t16-chess { --sq: min(11vw, 52px); container-type: inline-size; font-family: system-ui, sans-serif; color: #222; max-width: 100%; }
.t16-chess-status { margin: 4px 0 8px; min-height: 1.4em; font-size: 0.95rem; }
.t16-chess-board { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); grid-auto-rows: 1fr;
  width: min(100%, 26rem); aspect-ratio: 1; border: 2px solid #5b4636; border-radius: 4px; touch-action: manipulation; }
.t16-chess-sq { display: flex; align-items: center; justify-content: center; border: 0; padding: 0;
  font-size: min(calc(var(--sq) * 0.72), 9cqi); line-height: 1; cursor: pointer; position: relative; background: #f0d9b5; }
.t16-chess-sq.t16-chess-dark { background: #b58863; }
.t16-chess-sq.t16-chess-white-piece { color: #fff; text-shadow: 0 0 2px #000, 0 1px 2px #000; }
.t16-chess-sq.t16-chess-black-piece { color: #111; text-shadow: 0 0 2px rgba(255,255,255,.6); }
.t16-chess-sq.t16-chess-selected { outline: 3px solid #1a73e8; outline-offset: -3px; }
.t16-chess-sq.t16-chess-last { box-shadow: inset 0 0 0 3px rgba(26,115,232,.55); }
.t16-chess-dot::after { content: ""; position: absolute; width: 26%; height: 26%; border-radius: 50%;
  background: rgba(26,115,232,.5); }
.t16-chess-dot-cap::after { content: ""; position: absolute; inset: 6%; border-radius: 50%;
  border: 3px solid rgba(26,115,232,.6); }
.t16-chess-promo { display: flex; gap: 6px; margin-top: 8px; }
.t16-chess-promo button { font-size: 1.6rem; width: 48px; height: 48px; max-width: 22vw; cursor: pointer; }
.t16-chess:focus-visible { outline: 2px solid #1a73e8; }
`;

export function render(root, view_, moves, send) {
  if (!root || typeof root.appendChild !== 'function') {
    throw new Error('render requires a DOM root element');
  }
  const v = view_ || {};
  const legalMoves = Array.isArray(moves) ? moves : [];
  const myTurn = v.turn === v.seat && legalMoves.length > 0;

  while (root.firstChild) root.removeChild(root.firstChild);

  const doc = globalThis.document;
  const el = (tag, cls, text) => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  const style = el('style');
  style.textContent = CSS;
  root.appendChild(style);

  const wrap = el('div', 't16-chess');
  const status = el('div', 't16-chess-status');
  status.setAttribute('aria-live', 'polite');
  wrap.appendChild(status);

  const boardEl = el('div', 't16-chess-board');
  boardEl.setAttribute('role', 'grid');
  boardEl.setAttribute('aria-label', 'Chess board');
  wrap.appendChild(boardEl);

  const promoEl = el('div', 't16-chess-promo');
  promoEl.hidden = true;
  wrap.appendChild(promoEl);

  root.appendChild(wrap);

  const flip = v.seat === 1;
  let selected = null; // square index or null
  let pendingPromo = null; // {from,to} while chooser open

  const toDisplay = (idx) => {
    const r = Math.floor(idx / 8), c = idx % 8;
    return flip ? [7 - r, 7 - c] : [r, c];
  };

  function describe(idx) {
    const p = (v.board || [])[idx];
    const label = sqName(idx);
    if (!p) return label + ', empty';
    const names = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
    return label + ', ' + (p === p.toUpperCase() ? 'white ' : 'black ') + names[p.toLowerCase()];
  }

  function setStatus() {
    if (v.status && v.status !== 'ongoing' && v.status !== 'check') {
      status.textContent = v.status;
    } else if (v.check) {
      status.textContent = v.turn === v.seat ? 'Your turn — check!' : 'Check!';
    } else if (myTurn) {
      status.textContent = 'Your turn';
    } else {
      status.textContent = 'Waiting for opponent…';
    }
  }

  function showPromo(from, to) {
    const cands = legalMoves.filter((m) => m.from === from && m.to === to);
    if (cands.length === 0) return;
    if (cands.length === 1) { send(cands[0]); return; }
    pendingPromo = { from, to };
    promoEl.hidden = false;
    promoEl.textContent = '';
    const label = el('span', null, 'Promote to:');
    promoEl.appendChild(label);
    for (const m of cands) {
      const t = (m.promo || 'q').toLowerCase();
      const btn = el('button', null, GLYPH[t]);
      btn.setAttribute('aria-label', 'Promote to ' + t);
      btn.addEventListener('click', () => {
        pendingPromo = null;
        promoEl.hidden = true;
        send(m);
      });
      promoEl.appendChild(btn);
    }
    const cancel = el('button', null, 'Cancel');
    cancel.addEventListener('click', () => {
      pendingPromo = null;
      promoEl.hidden = true;
      selected = null;
      paint();
    });
    promoEl.appendChild(cancel);
  }

  function clickSquare(idx) {
    if (!myTurn) return;
    const name = sqName(idx);
    const fromMoves = legalMoves.filter((m) => m.from === name);
    if (selected != null) {
      const target = sqName(selected);
      if (selected === idx) {
        selected = null;
        paint();
        return;
      }
      const cands = legalMoves.filter((m) => m.from === target && m.to === name);
      if (cands.length > 0) {
        if (cands.length === 1) {
          send(cands[0]);
        } else {
          showPromo(target, name);
        }
        return;
      }
      if (fromMoves.length > 0) {
        selected = idx;
        paint();
        return;
      }
      selected = null;
      paint();
      return;
    }
    if (fromMoves.length > 0) {
      selected = idx;
      paint();
    }
  }

  function paint() {
    while (boardEl.firstChild) boardEl.removeChild(boardEl.firstChild);
    const selectedName = selected == null ? null : sqName(selected);
    const targets = selectedName
      ? new Set(legalMoves.filter((m) => m.from === selectedName).map((m) => m.to))
      : new Set();
    const lastFrom = v.lastMove ? sqName(v.lastMove.from) : null;
    const lastTo = v.lastMove ? sqName(v.lastMove.to) : null;

    for (let dr = 0; dr < 8; dr++) {
      for (let dc = 0; dc < 8; dc++) {
        const [r, c] = flip ? [7 - dr, 7 - dc] : [dr, dc];
        const idx = r * 8 + c;
        const label = sqName(idx);
        const p = (v.board || [])[idx];
        const btn = el('button', 't16-chess-sq ' + ((dr + dc) % 2 ? 't16-chess-dark' : ''));
        btn.setAttribute('aria-label', describe(idx));
        if (p) {
          btn.textContent = GLYPH[p.toLowerCase()];
          btn.classList.add(p === p.toUpperCase() ? 't16-chess-white-piece' : 't16-chess-black-piece');
        }
        if (label === selectedName) btn.classList.add('t16-chess-selected');
        if (label === lastFrom || label === lastTo) btn.classList.add('t16-chess-last');
        if (targets.has(label)) {
          btn.classList.add(p ? 't16-chess-dot-cap' : 't16-chess-dot');
        }
        btn.addEventListener('click', () => clickSquare(idx));
        boardEl.appendChild(btn);
      }
    }
    setStatus();
  }

  paint();
}