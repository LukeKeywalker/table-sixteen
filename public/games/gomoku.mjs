// Gomoku (freestyle five-in-a-row) on a 15x15 board.
//
// Rules (inline, per assignment):
// - Two or more players take turns placing one stone of their colour on any
//   empty intersection of a 15x15 board. Freestyle: there are no forbidden
//   moves (no overline or double-three restrictions).
// - The first player to place a stone that completes a run of five or more
//   consecutive stones horizontally, vertically or diagonally wins.
// - If all 225 intersections are filled with no five-in-a-row, the game is a
//   draw.
//
// Move representation: a JSON integer, the flat board index 0..224 where
// index = row * 15 + column. All state is plain JSON data. There is no
// hidden information.

export const id = 'gomoku';
export const name = 'Gomoku (Five in a Row)';
export const min = 2;
export const max = 4;

export const SIZE = 15;
const CELLS = SIZE * SIZE;

const DIRS = [
  [0, 1], // horizontal
  [1, 0], // vertical
  [1, 1], // diagonal down-right
  [1, -1], // diagonal down-left
];

const SEAT_COLORS = ['#1b1b1b', '#f6f2e7', '#d84a4a', '#3f9e63', '#5577dd', '#c9a23d'];

function inBounds(r, c) {
  return r >= 0 && r < SIZE && c >= 0 && c < SIZE;
}

function cellAt(board, r, c) {
  return board[r * SIZE + c];
}

// True if the stone just placed at idx (belonging to seat) completes five or
// more in a row.
function hasFiveAt(board, idx, seat) {
  const r0 = Math.floor(idx / SIZE);
  const c0 = idx % SIZE;
  for (const [dr, dc] of DIRS) {
    let count = 1;
    for (const sign of [1, -1]) {
      let r = r0 + dr * sign;
      let c = c0 + dc * sign;
      while (inBounds(r, c) && cellAt(board, r, c) === seat) {
        count += 1;
        r += dr * sign;
        c += dc * sign;
      }
    }
    if (count >= 5) return true;
  }
  return false;
}

// Scan the whole board for every seat that owns a five-or-more run.
function findWinners(board, players) {
  const winners = [];
  for (let seat = 1; seat <= players; seat += 1) {
    for (let idx = 0; idx < CELLS; idx += 1) {
      if (cellAt(board, Math.floor(idx / SIZE), idx % SIZE) !== seat) continue;
      if (hasFiveAt(board, idx, seat)) {
        winners.push(seat - 1); // report zero-based seats
        break;
      }
    }
  }
  return winners;
}

/**
 * Create a fresh game state for n seats.
 * state.turn is a zero-based numeric seat number.
 */
export function create(n, rng = Math.random) {
  void rng; // gomoku needs no randomness at setup
  if (!Number.isInteger(n) || n < 1) throw new Error('gomoku: players must be a positive integer');
  return {
    size: SIZE,
    players: n,
    turn: 0,
    board: new Array(CELLS).fill(0), // 0 empty, otherwise seat+1
    last: null, // flat index of the most recent move, or null
    count: 0, // stones placed so far
  };
}

function assertPlay(state) {
  const w = result(state);
  if (w) throw new Error('gomoku: game is already finished');
}

/** Legal moves for the current player: every empty intersection. */
export function legal(state) {
  if (result(state)) return [];
  const moves = [];
  for (let i = 0; i < CELLS; i += 1) {
    if (state.board[i] === 0) moves.push(i);
  }
  return moves;
}

/** Apply a move and return a NEW state. Throws on illegal input. */
export function apply(state, move) {
  assertPlay(state);
  if (!Number.isInteger(move) || move < 0 || move >= CELLS) {
    throw new Error('gomoku: move must be a board index');
  }
  if (state.board[move] !== 0) throw new Error('gomoku: that intersection is occupied');
  const seat = state.turn;
  const board = state.board.slice();
  board[move] = seat + 1;
  return {
    ...state,
    board,
    turn: (seat + 1) % state.players,
    last: move,
    count: state.count + 1,
  };
}

/** null while the game is running, otherwise {winners, summary}. */
export function result(state) {
  const winners = findWinners(state.board, state.players);
  if (winners.length > 0) {
    const seats = winners.map((s) => `seat ${s + 1}`).join(' and ');
    return { winners, summary: `${seats} connected five in a row and won.` };
  }
  if (state.count >= CELLS) {
    return { winners: [], summary: 'The board is full — a draw.' };
  }
  return null;
}

/** Safe public JSON view for a seated player (all gomoku data is public). */
export function view(state, seat) {
  void seat; // no private information in gomoku
  const r = result(state);
  return {
    size: state.size,
    players: state.players,
    board: state.board.slice(),
    turn: state.turn,
    last: state.last,
    count: state.count,
    over: r !== null,
    winners: r ? r.winners : null,
    summary: r ? r.summary : null,
  };
}

// ---------------------------------------------------------------------------
// Bot: heuristic threat scoring with immediate-win / forced-block logic and
// deterministic tie breaking via the supplied rng.
// ---------------------------------------------------------------------------

const FIVE = 10_000_000;
const OPEN_FOUR = 1_000_000;
const SIMPLE_FOUR = 100_000;
const OPEN_THREE = 10_000;
const SIMPLE_THREE = 1_000;

// Score one direction for a hypothetical stone at the centre of the 9-char
// window string (index 4 is always '1'): own '1', empty '0', blocked/opponent
// '2'. Returns the threat value of that direction.
function directionScore(s) {
  if (s.includes('11111')) return FIVE;
  if (s.includes('011110')) return OPEN_FOUR;
  if (
    s.includes('11110') || s.includes('01111') ||
    s.includes('10111') || s.includes('11011') || s.includes('11101')
  ) {
    return SIMPLE_FOUR;
  }
  if (
    s.includes('001110') || s.includes('011100') ||
    s.includes('010110') || s.includes('011010')
  ) {
    return OPEN_THREE;
  }
  if (s.includes('01110')) return SIMPLE_THREE;
  if (s.includes('11')) return 40;
  return 8;
}

// Evaluate placing a stone of colour `seat` at flat index `idx`.
function evaluateCell(state, idx, seat) {
  const r0 = Math.floor(idx / SIZE);
  const c0 = idx % SIZE;
  let total = 0;
  for (const [dr, dc] of DIRS) {
    let s = '';
    for (let k = -4; k <= 4; k += 1) {
      if (k === 0) {
        s += '1';
        continue;
      }
      const r = r0 + dr * k;
      const c = c0 + dc * k;
      if (!inBounds(r, c)) {
        s += '2';
        continue;
      }
      const v = cellAt(state.board, r, c);
      s += v === 0 ? '0' : v === seat + 1 ? '1' : '2';
    }
    const ds = directionScore(s);
    if (ds >= FIVE) return FIVE; // a win is worth more than any sum
    total += ds;
  }
  // Tiny centrality nudge so symmetric positions prefer the middle.
  const dist = Math.abs(r0 - 7) + Math.abs(c0 - 7);
  return total + (28 - dist) * 0.01;
}

// Cells where `seat` playing there right now would complete five or more.
function immediateWins(state, seat) {
  const out = [];
  for (let i = 0; i < CELLS; i += 1) {
    if (state.board[i] !== 0) continue;
    const board = state.board.slice();
    board[i] = seat + 1;
    if (hasFiveAt(board, i, seat + 1)) out.push(i);
  }
  return out;
}

// Candidate cells: empty, and near an existing stone (radius 2). Empty board
// is handled separately by the caller.
function candidates(state) {
  const near = new Set();
  for (let i = 0; i < CELLS; i += 1) {
    if (state.board[i] === 0) continue;
    const r0 = Math.floor(i / SIZE);
    const c0 = i % SIZE;
    for (let dr = -2; dr <= 2; dr += 1) {
      for (let dc = -2; dc <= 2; dc += 1) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (!inBounds(r, c)) continue;
        const j = r * SIZE + c;
        if (state.board[j] === 0) near.add(j);
      }
    }
  }
  return [...near].sort((a, b) => a - b);
}

function pickTied(options, rng) {
  if (options.length === 1) return options[0];
  let t = rng();
  if (!(t >= 0)) t = 0;
  if (t >= 1) t = 0.9999999999999999;
  return options[Math.floor(t * options.length)];
}

/** Choose one legal move for the current player. */
export function bot(state, rng = Math.random) {
  const moves = legal(state);
  if (moves.length === 0) throw new Error('gomoku: bot called with no legal moves');
  const seat = state.turn;

  if (state.count === 0) return Math.floor(CELLS / 2); // opening: centre

  const legalSet = new Set(moves);

  // 1. Take an immediate win.
  const wins = immediateWins(state, seat).filter((i) => legalSet.has(i));
  if (wins.length > 0) return pickTied(wins, rng);

  // 2. Otherwise block every immediate losing threat (opponent five next).
  const blocks = [];
  for (let other = 0; other < state.players; other += 1) {
    if (other === seat) continue;
    for (const i of immediateWins(state, other)) {
      if (legalSet.has(i) && !blocks.includes(i)) blocks.push(i);
    }
  }
  const pool = blocks.length > 0 ? blocks : candidates(state);
  const options = pool.length > 0 ? pool : moves;

  // 3. Score each option: attack value plus discounted defence value.
  let best = -Infinity;
  let bestList = [];
  for (const i of options) {
    let score = evaluateCell(state, i, seat);
    for (let other = 0; other < state.players; other += 1) {
      if (other === seat) continue;
      score += 0.9 * evaluateCell(state, i, other);
    }
    if (score > best + 1e-9) {
      best = score;
      bestList = [i];
    } else if (Math.abs(score - best) <= 1e-9) {
      bestList.push(i);
    }
  }
  return pickTied(bestList, rng);
}

// ---------------------------------------------------------------------------
// Rendering (DOM only inside render(); never at import time).
// ---------------------------------------------------------------------------

const STYLE_ID = 'gmk-styles';
const STYLE_TEXT = `
.gmk-root { font-family: system-ui, sans-serif; color: #222; max-width: 640px; }
.gmk-status { margin: 0 0 8px; padding: 6px 10px; border-radius: 6px;
  background: #f0e6d2; font-size: 0.95rem; min-height: 1.2em; }
.gmk-grid { display: grid; grid-template-columns: repeat(15, 1fr);
  gap: 1px; background: #8a6a3b; padding: 4px; border-radius: 8px;
  width: 100%; box-sizing: border-box; touch-action: manipulation; }
.gmk-cell { aspect-ratio: 1 / 1; padding: 0; border: 0; margin: 0;
  background: #d9a95b; border-radius: 2px; cursor: pointer; position: relative;
  font: inherit; }
.gmk-cell:disabled { cursor: default; }
.gmk-cell:not(:disabled):hover { background: #e6bc74; }
.gmk-cell:not(:disabled):focus-visible { outline: 3px solid #2456c8; outline-offset: -2px; }
.gmk-cell::after { content: ""; position: absolute; inset: 12%; border-radius: 50%;
  display: none; }
.gmk-cell.gmk-s1::after, .gmk-cell.gmk-s2::after, .gmk-cell.gmk-s3::after,
.gmk-cell.gmk-s4::after, .gmk-cell.gmk-s5::after { display: block; }
.gmk-cell.gmk-s1::after { background: #1b1b1b; }
.gmk-cell.gmk-s2::after { background: #f6f2e7; box-shadow: inset 0 0 0 1px #999; }
.gmk-cell.gmk-s3::after { background: #d84a4a; }
.gmk-cell.gmk-s4::after { background: #3f9e63; }
.gmk-cell.gmk-s5::after { background: #5577dd; }
.gmk-cell.gmk-last::before { content: ""; position: absolute; inset: 38%;
  border-radius: 50%; background: rgba(200, 40, 40, 0.85); z-index: 1; }
@media (max-width: 480px) { .gmk-grid { gap: 1px; padding: 2px; } }
`;

function ensureStyles(doc) {
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLE_TEXT;
    doc.head.appendChild(style);
  }
}

/**
 * Render the board into root. view is from view(), moves is the list of legal
 * move indices for the acting seat (empty for spectators / inactive seats),
 * send(move) submits a move.
 */
export function render(root, viewState, moves, send) {
  const doc = root.ownerDocument ?? document;
  ensureStyles(doc);
  root.textContent = '';

  const wrap = doc.createElement('div');
  wrap.className = 'gmk-root';

  const status = doc.createElement('p');
  status.className = 'gmk-status';
  status.setAttribute('aria-live', 'polite');
  if (viewState.over) {
    status.textContent = viewState.summary ?? 'Game over.';
  } else if (Array.isArray(moves) && moves.length > 0) {
    status.textContent = `Seat ${viewState.turn + 1} to move. Pick an empty intersection.`;
  } else {
    status.textContent = `Seat ${viewState.turn + 1} to move. Spectating.`;
  }
  wrap.appendChild(status);

  const grid = doc.createElement('div');
  grid.className = 'gmk-grid';
  grid.setAttribute('role', 'grid');
  grid.setAttribute('aria-label', 'Gomoku board, 15 by 15');

  const allowed = new Set(Array.isArray(moves) ? moves : []);
  const board = viewState.board ?? [];

  for (let i = 0; i < CELLS; i += 1) {
    const r = Math.floor(i / SIZE);
    const c = i % SIZE;
    const v = board[i] ?? 0;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'gmk-cell';
    if (v > 0) btn.classList.add(`gmk-s${Math.min(v, 5)}`);
    if (viewState.last === i && v > 0) btn.classList.add('gmk-last');
    const canPlay = v === 0 && allowed.has(i);
    btn.disabled = !canPlay;
    btn.dataset.move = String(i);
    btn.setAttribute(
      'aria-label',
      `Row ${r + 1}, column ${c + 1}: ` +
        (v > 0 ? `stone of seat ${v}` : 'empty') +
        (canPlay ? '. Activate to place your stone.' : '.'),
    );
    if (canPlay) {
      btn.addEventListener('click', () => send(i));
    }
    grid.appendChild(btn);
  }

  wrap.appendChild(grid);
  root.appendChild(wrap);
}
