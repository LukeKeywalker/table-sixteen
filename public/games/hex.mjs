// Hex — an original implementation of the connectivity race on a 9x9 board.
//
// Rules (inline summary, also shown in the UI):
// - Two players share a 9x9 board of hexagonal cells drawn as a square grid.
// - Red connects the TOP edge to the BOTTOM edge.
// - Blue connects the LEFT edge to the RIGHT edge.
// - Players alternate placing one stone of their colour on any empty cell.
// - A player wins the instant their colour forms an unbroken chain of
//   stones (or stones + the board edges they touch) between their two edges.
//   Hex boards can never be completely filled without someone winning, so
//   there are no draws.
// - Pie rule (swap): after Red places the very first stone, Blue may either
//   place a stone of their own OR swap sides, taking control of the colour of
//   that first stone while Red takes the other colour. After the swap Red
//   moves again. This balances Red's first-move advantage.
//
// This module follows the Table Sixteen shared contract:
//   id, name, min, max, create, legal, apply, result, view, bot, render.
// No DOM is touched at import time. All state is plain JSON.

export const id = 'hex';
export const name = 'Hex';
export const min = 2;
export const max = 2;

const SIZE = 9;
const EMPTY = 0;
const RED = 1; // seat 0 by default: top <-> bottom
const BLUE = 2; // seat 1 by default: left <-> right

const COLOR_NAME = { [RED]: 'Red', [BLUE]: 'Blue' };
const COLOR_GOAL = {
  [RED]: 'top edge to bottom edge',
  [BLUE]: 'left edge to right edge',
};

// Six hex neighbours on a square-grid rendering: E, W, SE, NW, SW, NE.
const DIRS = [
  [0, 1],
  [0, -1],
  [1, 0],
  [-1, 0],
  [1, -1],
  [-1, 1],
];

function inBounds(n, r, c) {
  return r >= 0 && r < n && c >= 0 && c < n;
}

function neighbours(n, i) {
  const r = Math.floor(i / n);
  const c = i % n;
  const out = [];
  for (const [dr, dc] of DIRS) {
    const nr = r + dr;
    const nc = c + dc;
    if (inBounds(n, nr, nc)) out.push(nr * n + nc);
  }
  return out;
}

function seatColor(state, seat) {
  if (state.swapped) return seat === 0 ? BLUE : RED;
  return seat === 0 ? RED : BLUE;
}

function emptyCells(state) {
  const out = [];
  for (let i = 0; i < state.board.length; i++) {
    if (state.board[i] === EMPTY) out.push(i);
  }
  return out;
}

function cloneState(state) {
  return {
    size: state.size,
    board: state.board.slice(),
    turn: state.turn,
    stones: state.stones,
    swapPending: state.swapPending,
    swapped: state.swapped,
    last: state.last,
    winner: state.winner,
  };
}

// ---------------------------------------------------------------- state ---

export function create(n, rng = Math.random) {
  // `n` is the number of seats (always 2 for Hex); board size is fixed 9x9.
  const seats = Number.isInteger(n) ? n : min;
  return {
    size: SIZE,
    board: new Array(SIZE * SIZE).fill(EMPTY),
    turn: 0, // zero-based seat number of the active player
    stones: 0, // stones placed so far (swap decisions excluded)
    swapPending: false, // true after Red's first stone, before Blue decides
    swapped: false, // true once the Pie-rule swap has been taken
    last: null, // last stone cell index, or 'swap', or null
    winner: -1, // -1 = game running, 0 or 1 = winning seat number
    rng: null, // rng is passed per call, never stored (keep state JSON-safe)
  };
}

// ---------------------------------------------------------------- moves ---

export function legal(state) {
  if (!state || state.winner >= 0) return [];
  const empties = emptyCells(state);
  if (state.swapPending) {
    // Active seat may swap sides, or decline by placing a stone.
    return [{ swap: true }, ...empties.map((cell) => ({ cell }))];
  }
  return empties.map((cell) => ({ cell }));
}

function assertLegalShape(state, move) {
  if (state.winner >= 0) throw new Error('game is already over');
  if (!move || typeof move !== 'object') throw new Error('move must be an object');
  if (move.swap !== undefined && typeof move.swap !== 'boolean') {
    throw new Error('move.swap must be a boolean');
  }
  if (move.swap === false && move.cell === undefined) {
    throw new Error('declining the swap requires placing a stone');
  }
  if (move.cell !== undefined) {
    if (!Number.isInteger(move.cell) || move.cell < 0 || move.cell >= state.board.length) {
      throw new Error('move.cell is out of range');
    }
  }
}

export function apply(state, move) {
  assertLegalShape(state, move);
  if (state.winner >= 0) throw new Error('game is already over');

  if (move.swap === true) {
    if (!state.swapPending || state.turn !== 1) {
      throw new Error('swap is not available right now');
    }
    const next = cloneState(state);
    next.swapped = true;
    next.swapPending = false;
    next.last = 'swap';
    next.turn = 0; // after a swap the original first player moves again
    return next;
  }

  const cell = move.cell;
  if (!Number.isInteger(cell)) throw new Error('move must place a stone on a cell');
  if (state.board[cell] !== EMPTY) throw new Error('cell is already occupied');
  if (state.turn === 0 && state.stones === 0) {
    // first move of the game: any empty cell is fine
  }

  const color = seatColor(state, state.turn);
  const next = cloneState(state);
  next.board[cell] = color;
  next.stones += 1;
  next.last = cell;
  // The very first stone of the game opens the Pie-rule swap window.
  next.swapPending = state.stones === 0 && !state.swapped;
  next.turn = state.turn === 0 ? 1 : 0;

  if (connected(next.board, next.size, color)) {
    next.winner = state.turn; // seat of the player who just completed the chain
  }
  return next;
}

// ------------------------------------------------------------ connectivity

function connected(board, n, color) {
  const enemy = color === RED ? BLUE : RED;
  const isStart = (i) => {
    const r = Math.floor(i / n);
    const c = i % n;
    return color === RED ? r === 0 : c === 0;
  };
  const isGoal = (i) => {
    const r = Math.floor(i / n);
    const c = i % n;
    return color === RED ? r === n - 1 : c === n - 1;
  };

  const seen = new Set();
  const stack = [];
  for (let i = 0; i < board.length; i++) {
    if (board[i] === color && isStart(i)) {
      seen.add(i);
      stack.push(i);
    }
  }
  while (stack.length) {
    const i = stack.pop();
    if (isGoal(i)) return true;
    for (const j of neighbours(n, i)) {
      if (board[j] === color && !seen.has(j)) {
        seen.add(j);
        stack.push(j);
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------- result --

export function result(state) {
  if (state.winner >= 0) {
    const color = seatColor(state, state.winner);
    return {
      winners: [state.winner],
      summary: `${COLOR_NAME[color]} wins: an unbroken chain links ${COLOR_GOAL[color]}.`,
    };
  }
  if (state.stones >= state.board.length) {
    // A full Hex board always contains a winner; kept for safety only.
    return { winners: [], summary: 'Draw: the board filled with no chain.' };
  }
  return null;
}

// ------------------------------------------------------------------ view --

export function view(state, seat) {
  const yourColor = Number.isInteger(seat) ? seatColor(state, seat) : null;
  return {
    size: state.size,
    board: state.board.slice(),
    turn: state.turn,
    stones: state.stones,
    last: state.last,
    winner: state.winner >= 0 ? state.winner : null,
    swapPending: state.swapPending,
    swapped: state.swapped,
    colors: [seatColor(state, 0), seatColor(state, 1)],
    colorNames: { [RED]: COLOR_NAME[RED], [BLUE]: COLOR_NAME[BLUE] },
    colorGoals: { [RED]: COLOR_GOAL[RED], [BLUE]: COLOR_GOAL[BLUE] },
    seat: Number.isInteger(seat) ? seat : null,
    yourColor,
    yourTurn: Number.isInteger(seat) && state.turn === seat && state.winner < 0,
  };
}

// ------------------------------------------------------------------- bot --

// Dijkstra field over the board for one colour.
// side 'start' seeds from that colour's start edge, 'goal' from its goal edge.
// Costs: own stone 0, empty cell 1, enemy stone impassable (Infinity).
function field(board, n, color, side) {
  const enemy = color === RED ? BLUE : RED;
  const N = n * n;
  const dist = new Array(N).fill(Infinity);
  const done = new Array(N).fill(false);
  const onEdge = (i) => {
    const r = Math.floor(i / n);
    const c = i % n;
    return side === 'start' ? (color === RED ? r === 0 : c === 0) : (color === RED ? r === n - 1 : c === n - 1);
  };
  for (let i = 0; i < N; i++) {
    if (onEdge(i) && board[i] !== enemy) dist[i] = board[i] === color ? 0 : 1;
  }
  for (;;) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < N; i++) {
      if (!done[i] && dist[i] < best) {
        best = dist[i];
        u = i;
      }
    }
    if (u === -1) break;
    done[u] = true;
    for (const v of neighbours(n, u)) {
      if (done[v]) continue;
      const step = board[v] === color ? 0 : board[v] === EMPTY ? 1 : Infinity;
      if (step === Infinity) continue;
      const alt = dist[u] + step;
      if (alt < dist[v]) dist[v] = alt;
    }
  }
  return dist;
}

function centerBias(n, i) {
  const r = Math.floor(i / n);
  const c = i % n;
  const mid = (n - 1) / 2;
  const dr = r - mid;
  const dc = c - mid;
  const hexDist = (Math.abs(dr) + Math.abs(dc) + Math.abs(dr + dc)) / 2;
  return 1 - hexDist / (n - 1);
}

function countNeighbors(board, n, i, color) {
  let k = 0;
  for (const j of neighbours(n, i)) if (board[j] === color) k++;
  return k;
}

export function bot(state, rng = Math.random) {
  const moves = legal(state);
  if (moves.length === 0) return null;

  // Pie rule: consider swapping when the opening stone is strong.
  if (state.swapPending) {
    const first = state.board.findIndex((v) => v !== EMPTY);
    if (first >= 0) {
      const n = state.size;
      const r = Math.floor(first / n);
      const c = first % n;
      const mid = (n - 1) / 2;
      const dr = r - mid;
      const dc = c - mid;
      const hexDist = (Math.abs(dr) + Math.abs(dc) + Math.abs(dr + dc)) / 2;
      if (hexDist <= 1) return { swap: true };
    }
  }

  const seat = state.turn;
  const myColor = seatColor(state, seat);
  const oppColor = myColor === RED ? BLUE : RED;
  const n = state.size;

  // Connection-potential heuristic:
  //  - ownA/ownB: shortest weighted path between my two edges through each cell.
  //    Cells with a low ownA+ownB sit on my best corridor.
  //  - oppA/oppB: the same for the opponent. Cells the opponent's shortest
  //    corridor runs through are urgent to contest or block.
  const ownA = field(state.board, n, myColor, 'start');
  const ownB = field(state.board, n, myColor, 'goal');
  const oppA = field(state.board, n, oppColor, 'start');
  const oppB = field(state.board, n, oppColor, 'goal');

  let bestScore = -Infinity;
  let candidates = [];
  for (const move of moves) {
    if (move.swap === true) continue; // swap handled above
    const i = move.cell;
    if (state.board[i] !== EMPTY) continue;
    let score = 0;
    if (Number.isFinite(ownA[i]) && Number.isFinite(ownB[i])) {
      score -= ownA[i] + ownB[i]; // prefer cells on my own shortest corridor
    } else {
      score -= 1000;
    }
    if (Number.isFinite(oppA[i]) && Number.isFinite(oppB[i])) {
      score -= 0.9 * (oppA[i] + oppB[i]); // contest/block the opponent's corridor
    }
    score += 0.25 * centerBias(n, i);
    score += 0.08 * countNeighbors(state.board, n, i, myColor);
    score += 0.04 * countNeighbors(state.board, n, i, oppColor);
    if (score > bestScore + 1e-9) {
      bestScore = score;
      candidates = [move];
    } else if (score > bestScore - 1e-9) {
      candidates.push(move);
    }
  }
  if (candidates.length === 0) return moves[0];
  // Deterministic tie breaking given the rng stream.
  return candidates[Math.floor(rng() * candidates.length) % candidates.length];
}

// ---------------------------------------------------------------- render --

let styleInjected = false;

const CSS = `
.hex-root { --hex-red: #b3402f; --hex-blue: #2b6f9e; --hex-bg: #f6f1e7;
  font-family: system-ui, sans-serif; color: #222; max-width: 560px; }
.hex-root .hex-status { margin: 0 0 8px; font-weight: 600; min-height: 1.4em; }
.hex-root .hex-board { display: grid; gap: 2px; width: 100%; max-width: 520px;
  aspect-ratio: 1 / 1; touch-action: manipulation; }
.hex-root .hex-cell { aspect-ratio: 1 / 1; border: 1px solid #b9ad98; border-radius: 4px;
  background: var(--hex-bg); padding: 0; cursor: pointer; min-width: 0; min-height: 0; }
.hex-root .hex-cell:disabled { cursor: default; opacity: 1; }
.hex-root .hex-cell.hex-red { background: var(--hex-red); border-color: var(--hex-red); }
.hex-root .hex-cell.hex-blue { background: var(--hex-blue); border-color: var(--hex-blue); }
.hex-root .hex-cell.hex-last { outline: 3px solid #e0b400; outline-offset: -3px; }
.hex-root .hex-cell.hex-edge-v { border-top-color: var(--hex-red); border-bottom-color: var(--hex-red); }
.hex-root .hex-edge-v.hex-mid-v { border-top-color: #b9ad98; border-bottom-color: #b9ad98; }
.hex-root .hex-cell.hex-edge-h { border-left-color: var(--hex-blue); border-right-color: var(--hex-blue); }
.hex-root .hex-edge-h.hex-mid-h { border-left-color: #b9ad98; border-right-color: #b9ad98; }
.hex-root .hex-cell:not(:disabled):hover { filter: brightness(1.1); }
.hex-root .hex-cell:focus-visible { outline: 3px solid #1a1a1a; outline-offset: 1px; }
.hex-root .hex-legend { display: flex; gap: 16px; flex-wrap: wrap; margin: 8px 0; font-size: 0.95em; }
.hex-root .hex-chip { display: inline-block; width: 0.9em; height: 0.9em; border-radius: 50%;
  vertical-align: -0.15em; margin-right: 4px; }
.hex-root .hex-chip.hex-red { background: var(--hex-red); }
.hex-root .hex-chip.hex-blue { background: var(--hex-blue); }
.hex-root .hex-swap { margin: 8px 0; padding: 8px 14px; font-size: 1em; border-radius: 6px;
  border: 2px solid #2b6f9e; background: #fff; cursor: pointer; }
.hex-root .hex-rules { margin-top: 10px; font-size: 0.9em; }
.hex-root .hex-rules summary { cursor: pointer; font-weight: 600; }
@media (max-width: 480px) {
  .hex-root .hex-board { gap: 1px; }
  .hex-root .hex-cell { border-radius: 2px; }
}
`;

export function render(root, view, moves, send) {
  if (!root || typeof root !== 'object') throw new Error('render needs a root element');
  root.textContent = '';

  if (!styleInjected && typeof document !== 'undefined' && document.head) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    styleInjected = true;
  }

  const wrap = document.createElement('div');
  wrap.className = 'hex-root';
  root.appendChild(wrap);

  const status = document.createElement('p');
  status.className = 'hex-status';
  status.setAttribute('aria-live', 'polite');
  wrap.appendChild(status);

  const res = view.winner !== null
    ? result({ winner: view.winner, stones: view.stones, board: view.board, size: view.size, swapped: view.swapped })
    : null;
  const names = ['Seat 1', 'Seat 2'];
  const colorName = (c) => view.colorNames[c] || 'Player';
  if (res) {
    status.textContent = res.summary;
  } else if (view.swapPending) {
    status.textContent = `${colorName(view.colors[1])} to move: place a stone or swap sides.`;
  } else if (view.yourTurn) {
    status.textContent = `Your turn — you are ${colorName(view.yourColor)}.`;
  } else {
    status.textContent = `${colorName(view.colors[view.turn])} to move.`;
  }

  const n = view.size;
  const boardEl = document.createElement('div');
  boardEl.className = 'hex-board';
  boardEl.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
  boardEl.setAttribute('role', 'group');
  boardEl.setAttribute('aria-label', `Hex board, ${n} by ${n}`);
  wrap.appendChild(boardEl);

  const cellMoves = new Set(moves.filter((m) => Number.isInteger(m.cell)).map((m) => m.cell));
  for (let i = 0; i < n * n; i++) {
    const r = Math.floor(i / n);
    const c = i % n;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hex-cell';
    if (r === 0 || r === n - 1) btn.classList.add('hex-edge-v');
    else btn.classList.add('hex-mid-v');
    if (c === 0 || c === n - 1) btn.classList.add('hex-edge-h');
    else btn.classList.add('hex-mid-h');
    const value = view.board[i];
    const stateLabel =
      value === EMPTY ? 'empty' : `${colorName(value)} stone`;
    btn.setAttribute(
      'aria-label',
      `Row ${r + 1}, column ${c + 1}: ${stateLabel}${view.last === i ? ', last move' : ''}`,
    );
    if (value !== EMPTY) btn.classList.add(value === 1 ? 'hex-red' : 'hex-blue');
    if (view.last === i) btn.classList.add('hex-last');
    const playable = cellMoves.has(i);
    btn.disabled = !playable;
    if (playable) {
      btn.addEventListener('click', () => send({ cell: i }));
    }
    boardEl.appendChild(btn);
  }

  if (moves.some((m) => m.swap === true)) {
    const swapBtn = document.createElement('button');
    swapBtn.type = 'button';
    swapBtn.className = 'hex-swap';
    swapBtn.textContent = 'Swap sides (Pie rule)';
    swapBtn.addEventListener('click', () => send({ swap: true }));
    wrap.appendChild(swapBtn);
  }

  const legend = document.createElement('p');
  legend.className = 'hex-legend';
  const chipRed = document.createElement('span');
  chipRed.innerHTML = '<span class="hex-chip hex-red"></span>';
  const redText = document.createElement('span');
  redText.textContent = `Red links top to bottom.`;
  chipRed.appendChild(redText);
  const chipBlue = document.createElement('span');
  chipBlue.innerHTML = '<span class="hex-chip hex-blue"></span>';
  const blueText = document.createElement('span');
  blueText.textContent = 'Blue links left to right.';
  chipBlue.appendChild(blueText);
  legend.append(chipRed, chipBlue);
  wrap.appendChild(legend);

  const rules = document.createElement('details');
  rules.className = 'hex-rules';
  const sum = document.createElement('summary');
  sum.textContent = 'Rules';
  rules.appendChild(sum);
  const body = document.createElement('div');
  body.innerHTML =
    '<p>Players alternate placing stones on empty cells of a 9×9 hexagonal board. ' +
    '<strong>Red</strong> wins with an unbroken chain of stones from the <strong>top</strong> edge to the <strong>bottom</strong> edge. ' +
    '<strong>Blue</strong> wins with an unbroken chain from the <strong>left</strong> edge to the <strong>right</strong> edge. ' +
    'Chains may pass diagonally through the six neighbouring hexes; edges count as connected to any stone touching them. ' +
    'A Hex board cannot fill without a winner, so there are no draws. ' +
    '<strong>Pie rule:</strong> after Red places the first stone, Blue may swap sides instead of moving, taking over Red’s colour while Red takes Blue’s. Then Red moves again. ' +
    'This balances Red’s first-move advantage.</p>';
  rules.appendChild(body);
  wrap.appendChild(rules);
}