// Reversi (Othello-style) — Table Sixteen game module.
//
// Rules (inline, original implementation):
// - 8x8 board. Two seats. Seat 0 starts with a disc in the middle; the
//   standard opening setup is used (seat 0 moves first).
// - A move is a single integer 0..63 (row*8+col) naming an empty cell where
//   the current player brackets one or more contiguous opponent discs
//   between the new disc and an existing disc of the same player, in any of
//   the eight directions. All bracketed opponent discs flip.
// - Forced passes: if the player to move has no legal move but the game is
//   not over, the turn passes automatically back (apply handles this, so a
//   live state always offers the turn player at least one legal move).
// - The game ends when neither player can move (board full or fully blocked).
//   The winner is the seat with more discs; equal disc counts is a draw.
//
// Exports: id, name, min, max, create, legal, apply, result, view, bot, render.
// No DOM access at import time. Styles are namespaced with the rv- prefix.

export const id = 'reversi';
export const name = 'Reversi';
export const min = 2;
export const max = 2;

const SIZE = 8;
const CELLS = SIZE * SIZE;
const DIRS = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1], [0, 1],
  [1, -1], [1, 0], [1, 1],
];

const rowOf = (i) => (i / SIZE) | 0;
const colOf = (i) => i % SIZE;
const idx = (r, c) => r * SIZE + c;
const inBounds = (r, c) => r >= 0 && r < SIZE && c >= 0 && c < SIZE;

// Positional weights for the bot heuristic: corners are gold, squares next
// to an open corner (X and C squares) are bad because they hand over the
// corner later.
const WEIGHTS = [
  120, -20, 15, 5, 5, 15, -20, 120,
  -20, -40, -2, -2, -2, -2, -40, -20,
  15, -2, 1, 1, 1, 1, -2, 15,
  5, -2, 1, 1, 1, 1, -2, 5,
  5, -2, 1, 1, 1, 1, -2, 5,
  15, -2, 1, 1, 1, 1, -2, 15,
  -20, -40, -2, -2, -2, -2, -40, -20,
  120, -20, 15, 5, 5, 15, -20, 120,
];
const CORNERS = [0, 7, 56, 63];
// Squares diagonally adjacent to a corner; only dangerous while the corner
// itself is empty.
const X_SQUARES = [9, 14, 49, 54];
// Squares orthogonally adjacent to a corner; dangerous while the corner and
// the X square are both empty.
const C_SQUARES = [1, 6, 8, 15, 48, 55, 57, 62];

function emptyBoard() {
  return new Array(CELLS).fill(0);
}

function initialBoard(n) {
  const board = emptyBoard();
  // Standard opening: seat 0 diagonally at d5/e4 pattern.
  board[idx(3, 3)] = 1;
  board[idx(4, 4)] = 1;
  board[idx(3, 4)] = 2;
  board[idx(4, 3)] = 2;
  return board;
}

// Returns the list of cells the player would capture by playing at cell i.
// Empty array means the cell is not legal for player.
function capturesFor(board, i, player) {
  if (i < 0 || i >= CELLS || board[i] !== 0) return [];
  const r = rowOf(i);
  const c = colOf(i);
  const captured = [];
  for (const [dr, dc] of DIRS) {
    let rr = r + dr;
    let cc = c + dc;
    const run = [];
    while (inBounds(rr, cc) && board[idx(rr, cc)] !== 0 && board[idx(rr, cc)] !== player) {
      run.push(idx(rr, cc));
      rr += dr;
      cc += dc;
    }
    if (run.length > 0 && inBounds(rr, cc) && board[idx(rr, cc)] === player) {
      captured.push(...run);
    }
  }
  return captured;
}

function movesFor(board, player) {
  const moves = [];
  for (let i = 0; i < CELLS; i++) {
    if (board[i] === 0 && capturesFor(board, i, player).length > 0) moves.push(i);
  }
  return moves;
}

function anyMoves(board, player) {
  for (let i = 0; i < CELLS; i++) {
    if (board[i] === 0 && capturesFor(board, i, player).length > 0) return true;
  }
  return false;
}

function counts(board) {
  const scores = new Array(max).fill(0);
  for (const v of board) {
    if (v >= 1 && v <= max) scores[v - 1]++;
  }
  return scores;
}

function isOver(board, n) {
  for (let p = 0; p < n; p++) {
    if (anyMoves(board, p + 1)) return false;
  }
  return true;
}

function cloneState(state) {
  return {
    turn: state.turn,
    board: state.board.slice(),
    lastMove: state.lastMove,
    passCount: state.passCount,
    moveNumber: state.moveNumber,
  };
}

export function create(n, rng = Math.random) {
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`reversi supports ${min}-${max} players`);
  }
  const board = initialBoard(n);
  // rng is accepted for contract symmetry; the opening position is fixed.
  void rng;
  return {
    turn: 0,
    board,
    lastMove: null,
    passCount: 0,
    moveNumber: 0,
  };
}

export function legal(state) {
  return movesFor(state.board, state.turn + 1);
}

export function apply(state, move) {
  const board = state.board;
  const player = state.turn + 1;
  if (!Number.isInteger(move) || move < 0 || move >= CELLS) {
    throw new Error('move must be a board index 0..63');
  }
  const captured = capturesFor(board, move, player);
  if (captured.length === 0) {
    throw new Error('illegal move');
  }
  const next = cloneState(state);
  next.board[move] = player;
  for (const c of captured) next.board[c] = player;
  next.lastMove = move;
  next.moveNumber = state.moveNumber + 1;

  const opponent = (state.turn + 1) % max;
  const opponentMoves = movesFor(next.board, opponent + 1);
  const selfMoves = movesFor(next.board, state.turn + 1);
  if (opponentMoves.length > 0) {
    next.turn = opponent;
    next.passCount = 0;
  } else if (selfMoves.length > 0) {
    // Opponent is forced to pass; turn comes back to the mover.
    next.turn = state.turn;
    next.passCount = state.passCount + 1;
  } else {
    // Neither player can move: game over. Keep the turn on the mover so the
    // snapshot still names the last active seat.
    next.turn = state.turn;
    next.passCount = state.passCount + 1;
  }
  return next;
}

export function result(state) {
  const n = max;
  if (!isOver(state.board, n)) return null;
  const scores = counts(state.board);
  let best = -1;
  let tied = 0;
  for (let p = 0; p < n; p++) {
    if (scores[p] > best) {
      best = scores[p];
      tied = 1;
    } else if (scores[p] === best) {
      tied++;
    }
  }
  // A draw reports an empty winners array per the shared contract.
  const winners = tied === 1 ? [scores.indexOf(best)] : [];
  const summary = winners.length === 1
    ? `Seat ${winners[0]} wins ${scores[winners[0]]} to ${scores[1 - winners[0]]}`
    : `Draw with ${best} discs each`;
  return { winners, summary };
}

export function view(state, seat) {
  const n = max;
  const rows = [];
  for (let r = 0; r < SIZE; r++) {
    const row = [];
    for (let c = 0; c < SIZE; c++) {
      row.push(state.board[idx(r, c)]);
    }
    rows.push(row);
  }
  const scores = counts(state.board);
  return {
    size: SIZE,
    rows,
    turn: state.turn,
    seat: Number.isInteger(seat) ? seat : null,
    scores,
    lastMove: state.lastMove,
    passCount: state.passCount,
    moveNumber: state.moveNumber,
    over: result(state) !== null,
  };
}

function shuffleTies(items, rng) {
  // Fisher-Yates driven by the supplied rng so behaviour is deterministic
  // for a seeded rng and random otherwise.
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

export function bot(state, rng = Math.random) {
  const moves = movesFor(state.board, state.turn + 1);
  if (moves.length === 0) return null;
  if (moves.length === 1) return moves[0];

  const player = state.turn + 1;
  const opponent = ((state.turn + 1) % max) + 1;
  const board = state.board;
  const empties = board.reduce((acc, v) => acc + (v === 0 ? 1 : 0), 0);
  const scores = counts(board);
  const discDiff = scores[player - 1] - scores[opponent - 1];
  // Early game: positional play matters. Late game: disc count dominates.
  const discWeight = empties <= 12 ? 10 : (empties <= 24 ? 3 : 1);
  const mobWeight = empties <= 16 ? 4 : 8;
  const myMob = movesFor(board, player).length;
  const oppMob = movesFor(board, opponent).length;

  let bestValue = -Infinity;
  let candidates = [];
  for (const move of moves) {
    // Simulate the move to evaluate the position it hands the opponent.
    const sim = board.slice();
    sim[move] = player;
    for (const c of capturesFor(board, move, player)) sim[c] = player;

    let value = WEIGHTS[move] * 4;
    // Corner ownership bonus.
    for (const corner of CORNERS) {
      if (sim[corner] === player) value += 60;
    }
    // X and C square adjacency handling.
    const cornerOwner = (corner) => sim[corner];
    for (const x of X_SQUARES) {
      const adjacentCorner = CORNERS.find((corner) => {
        const cr = rowOf(corner);
        const cc = colOf(corner);
        return Math.abs(cr - rowOf(x)) === 1 && Math.abs(cc - colOf(x)) === 1;
      });
      if (sim[x] === player && cornerOwner(adjacentCorner) === 0) value -= 50;
      if (sim[x] === opponent && cornerOwner(adjacentCorner) === 0) value += 30;
    }
    for (const c of C_SQUARES) {
      const adjacentCorner = CORNERS.find((corner) => {
        const cr = rowOf(corner);
        const cc = colOf(corner);
        return (cr === rowOf(c) && Math.abs(cc - colOf(c)) === 1)
          || (cc === colOf(c) && Math.abs(cr - rowOf(c)) === 1);
      });
      const xBetween = X_SQUARES.find((x) => {
        const xr = rowOf(x);
        const xc = colOf(x);
        const cr = rowOf(c);
        const cc = colOf(c);
        return Math.abs(xr - cr) === 1 && Math.abs(xc - cc) === 1;
      });
      if (sim[c] === player && cornerOwner(adjacentCorner) === 0 && sim[xBetween] === 0) value -= 25;
    }
    // Mobility and disc parity.
    const myMobAfter = movesFor(sim, player).length;
    const oppMobAfter = movesFor(sim, opponent).length;
    value += (oppMobAfter - myMobAfter) * mobWeight * 0.5;
    const newScores = counts(sim);
    value += (newScores[player - 1] - newScores[opponent - 1] - discDiff) * discWeight;

    if (value > bestValue + 1e-9) {
      bestValue = value;
      candidates = [move];
    } else if (Math.abs(value - bestValue) <= 1e-9) {
      candidates.push(move);
    }
  }
  if (candidates.length === 1) return candidates[0];
  const shuffled = shuffleTies(candidates, rng);
  return shuffled[0];
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const STYLE = `
.rv-board {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 2px;
  width: min(92vw, 480px);
  aspect-ratio: 1 / 1;
  background: #14532d;
  padding: 6px;
  border-radius: 8px;
  margin: 0 auto;
  touch-action: manipulation;
}
.rv-cell {
  position: relative;
  border: 1px solid #0c3b1f;
  background: #166534;
  border-radius: 4px;
  padding: 0;
  cursor: default;
  min-width: 0;
  min-height: 0;
}
.rv-cell:focus-visible {
  outline: 3px solid #fde047;
  outline-offset: -3px;
  z-index: 1;
}
.rv-move {
  cursor: pointer;
  background: #1c7a41;
}
.rv-move:hover { background: #249152; }
.rv-disc {
  position: absolute;
  inset: 12%;
  border-radius: 50%;
}
.rv-disc-1 { background: radial-gradient(circle at 35% 30%, #6b7280, #111827); }
.rv-disc-2 { background: radial-gradient(circle at 35% 30%, #ffffff, #d1d5db); }
.rv-hint {
  position: absolute;
  inset: 34%;
  border-radius: 50%;
  background: rgba(253, 224, 71, 0.55);
}
.rv-status {
  text-align: center;
  font: 600 14px/1.4 system-ui, sans-serif;
  color: #e5e7eb;
  margin: 8px 0;
}
.rv-scores {
  display: flex;
  justify-content: center;
  gap: 16px;
  font: 600 14px system-ui, sans-serif;
  color: #e5e7eb;
  margin: 4px 0 8px;
}
.rv-wrap { max-width: 520px; margin: 0 auto; }
`;

let styleInjected = false;
function ensureStyle(doc) {
  if (styleInjected || !doc || !doc.head) return;
  const style = doc.createElement('style');
  style.id = 'rv-style';
  style.textContent = STYLE;
  doc.head.appendChild(style);
  styleInjected = true;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function render(root, viewState, moves, send) {
  const doc = (root && root.ownerDocument) || globalThis.document;
  if (!doc || typeof doc.createElement !== 'function') {
    throw new Error('render requires a DOM');
  }
  ensureStyle(doc);
  const legalMoves = Array.isArray(moves) ? new Set(moves) : new Set();
  const board = viewState.rows;
  const turn = viewState.turn;

  clear(root);
  const wrap = doc.createElement('div');
  wrap.className = 'rv-wrap';

  const status = doc.createElement('p');
  status.className = 'rv-status';
  status.setAttribute('role', 'status');
  if (viewState.over) {
    const res = result({ board: flatten(board), turn, passCount: viewState.passCount, moveNumber: viewState.moveNumber, lastMove: viewState.lastMove });
    status.textContent = res ? res.summary : 'Game over';
  } else if (legalMoves.size === 0) {
    status.textContent = `Waiting for seat ${turn + 1}…`;
  } else {
    status.textContent = `Seat ${turn + 1} to move. ${legalMoves.size} legal ${legalMoves.size === 1 ? 'move' : 'moves'}.`;
  }
  wrap.appendChild(status);

  const scores = doc.createElement('p');
  scores.className = 'rv-scores';
  scores.textContent = `Seat 1: ${viewState.scores[0]} · Seat 2: ${viewState.scores[1]}`;
  wrap.appendChild(scores);

  const grid = doc.createElement('div');
  grid.className = 'rv-board';
  grid.setAttribute('role', 'grid');
  grid.setAttribute('aria-label', 'Reversi board, 8 by 8');

  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const i = idx(r, c);
      const value = board[r][c];
      const isLegal = legalMoves.has(i);
      const cell = doc.createElement(isLegal ? 'button' : 'div');
      cell.className = 'rv-cell' + (isLegal ? ' rv-move' : '');
      cell.setAttribute('role', 'gridcell');
      const label = `Row ${r + 1}, column ${c + 1}, `
        + (value === 0 ? 'empty' : `seat ${value} disc`)
        + (isLegal ? ', legal move' : '');
      cell.setAttribute('aria-label', label);
      if (value !== 0) {
        const disc = doc.createElement('span');
        disc.className = `rv-disc rv-disc-${value}`;
        cell.appendChild(disc);
      }
      if (isLegal) {
        const hint = doc.createElement('span');
        hint.className = 'rv-hint';
        hint.setAttribute('aria-hidden', 'true');
        cell.appendChild(hint);
        if (typeof send === 'function') {
          cell.addEventListener('click', () => send(i));
        }
      } else {
        cell.setAttribute('tabindex', '-1');
        cell.setAttribute('aria-disabled', 'true');
      }
      grid.appendChild(cell);
    }
  }
  wrap.appendChild(grid);
  root.appendChild(wrap);
}

function flatten(rows) {
  const out = [];
  for (const row of rows) out.push(...row);
  return out;
}