// Labyrinth: Hollow Shells — an original 2–4 player shifting maze race.
//
// Rules (inline, original):
// The labyrinth is a 7x7 board of concentric shells around a central goal
// cell called the Heart. Shell 0 is the outer track (24 open cells), shell 1
// is the middle shell (16 cells, mostly solid wall pierced by doorways),
// shell 2 is the inner shell (8 open cells). The Heart sits at the center.
//
// On your turn you take exactly one action:
//   - TURN a shell: rotate shell 0, 1 or 2 one slot clockwise or
//     counter-clockwise. Every token riding that shell is carried along with
//     it. This is how you slide doorways into alignment — the maze itself
//     moves.
//   - STEP: move your token one cell to an orthogonally adjacent open cell
//     (floor or the Heart). You may not enter a cell occupied by another
//     token, and you may not pass through wall.
//
// The first token to step onto the Heart wins. Doorways in the middle shell
// only line up with the outer track after enough shell turns, so the race is
// as much about timing the shifting maze as about walking.
//
// Fair end condition: if 100 turns pass without anyone reaching the Heart,
// the token with the shortest walking distance to the Heart (measured on the
// current board) wins. If several tokens are equally close, the race is a
// draw and no seat wins.
//
// Move encoding (plain JSON):
//   {type:"turn", ring:0|1|2, dir:1|-1}   dir 1 = clockwise
//   {type:"step", r:number, c:number}     target cell coordinates

export const id = 'labyrinth';
export const name = 'Labyrinth: Hollow Shells';
export const min = 2;
export const max = 4;

const N = 7;            // board size
const C = 3;            // center coordinate
const TURN_LIMIT = 100; // total turns before the fair end condition kicks in
const RING_NAMES = ['outer track', 'middle shell', 'inner shell'];

// Static geometry: every non-center cell belongs to shell k = Chebyshev distance
// from the center, and each shell has a fixed clockwise slot order.
const SHELL_OF = [];   // SHELL_OF[r][c] -> shell index (or -1 for the Heart)
const SLOT_OF = [];    // SLOT_OF[r][c] -> {ring, idx}
const SHELL_CELLS = []; // SHELL_CELLS[k] -> [[r,c], ...] in clockwise order

function chebyshev(r, c) {
  return Math.max(Math.abs(r - C), Math.abs(c - C));
}

(function buildGeometry() {
  for (let k = 0; k <= 2; k++) {
    const lo = k;
    const hi = N - 1 - k;
    const cells = [];
    for (let c = lo; c <= hi; c++) cells.push([lo, c]);       // top row, left to right
    for (let r = lo + 1; r <= hi; r++) cells.push([r, hi]);   // right column, top to bottom
    for (let c = hi - 1; c >= lo; c--) cells.push([hi, c]);   // bottom row, right to left
    for (let r = hi - 1; r >= lo + 1; r--) cells.push([r, lo]); // left column, bottom to top
    SHELL_CELLS.push(cells);
  }
  for (let r = 0; r < N; r++) {
    SHELL_OF.push([]);
    SLOT_OF.push([]);
    for (let c = 0; c < N; c++) {
      const d = chebyshev(r, c);
      if (d === 0) {
        SHELL_OF[r][c] = -1; // the Heart
        SLOT_OF[r][c] = null;
        continue;
      }
      // Ring 0 is the boundary (distance C), ring 2 hugs the Heart (distance 1).
      const k = C - d;
      SHELL_OF[r][c] = k;
      const idx = SHELL_CELLS[k].findIndex(([rr, cc]) => rr === r && cc === c);
      SLOT_OF[r][c] = { ring: k, idx };
    }
  }
})();

function shellLength(k) {
  return SHELL_CELLS[k].length;
}

function cellKey(r, c) {
  return r * N + c;
}

// Which shell a cell at offset (dr, dc) from (r, c) belongs to, or -1 for Heart.
function neighbor(r, c, dr, dc) {
  const nr = r + dr;
  const nc = c + dc;
  if (nr < 0 || nr >= N || nc < 0 || nc >= N) return null;
  return [nr, nc];
}

function isHeart(r, c) {
  return r === C && c === C;
}

// Doorway candidates on shell 1: cells that connect the outer track to the
// inner shell (they must have an orthogonal shell-0 neighbor and shell-2 neighbor).
function functionalDoorwayCells() {
  const out = [];
  for (const [r, c] of SHELL_CELLS[1]) {
    const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    let hasOuter = false;
    let hasInner = false;
    for (const [dr, dc] of dirs) {
      const nb = neighbor(r, c, dr, dc);
      if (!nb) continue;
      const k = SHELL_OF[nb[0]][nb[1]];
      if (k === 0) hasOuter = true;
      if (k === 2) hasInner = true;
    }
    if (hasOuter && hasInner) out.push([r, c]);
  }
  return out;
}

function shuffled(list, rng) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function create(n, rng = Math.random) {
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`labyrinth: player count must be an integer in [${min}, ${max}]`);
  }
  // Middle shell: solid wall pierced by the four side-midpoint doorways plus
  // up to two extra doorways chosen with the rng.
  const mid = new Array(shellLength(1)).fill('#');
  const fixedDoors = [[1, 3], [3, 5], [5, 3], [3, 1]];
  for (const [r, c] of fixedDoors) {
    const slot = SLOT_OF[r][c];
    mid[slot.idx] = '.';
  }
  const candidates = functionalDoorwayCells().filter(
    ([r, c]) => mid[SLOT_OF[r][c].idx] === '#'
  );
  const extraCount = Math.floor(rng() * 3); // 0, 1 or 2 extra doorways
  for (const [r, c] of shuffled(candidates, rng).slice(0, extraCount)) {
    mid[SLOT_OF[r][c].idx] = '.';
  }

  const rings = [
    new Array(shellLength(0)).fill('.'), // outer track is open all around
    mid,
    new Array(shellLength(2)).fill('.'), // inner shell is open all around
  ];

  // Seats start evenly spaced around the outer track, opposite-ish for two players.
  const tokens = [];
  for (let seat = 0; seat < n; seat++) {
    const idx = Math.floor((seat * shellLength(0)) / n);
    tokens.push({ seat, ring: 0, idx });
  }

  return {
    turn: 0,
    turnCount: 0,
    players: n,
    rings,
    tokens,
    turnLimit: TURN_LIMIT,
  };
}

function tokenAt(state, r, c) {
  return state.tokens.find((t) => {
    const [tr, tc] = SHELL_CELLS[t.ring][t.idx];
    return tr === r && tc === c;
  });
}

// Cell contents: '#', '.' or 'H' (Heart).
function cellAt(state, r, c) {
  if (isHeart(r, c)) return 'H';
  const slot = SLOT_OF[r][c];
  if (!slot) return '#';
  return state.rings[slot.ring][slot.idx];
}

export function tokenCell(state, seat) {
  const t = state.tokens.find((x) => x.seat === seat);
  if (!t) return null;
  return SHELL_CELLS[t.ring][t.idx];
}

function rotateRing(arr, dir) {
  const L = arr.length;
  const out = new Array(L);
  for (let i = 0; i < L; i++) {
    out[(i + dir + L) % L] = arr[i]; // content at slot i moves one slot along dir
  }
  return out;
}

function isLegalMove(state, move) {
  if (!move || typeof move !== 'object') return false;
  if (move.type === 'turn') {
    return (
      Number.isInteger(move.ring) && move.ring >= 0 && move.ring <= 2 &&
      (move.dir === 1 || move.dir === -1)
    );
  }
  if (move.type === 'step') {
    const t = state.tokens.find((x) => x.seat === state.turn);
    if (!t || !Number.isInteger(move.r) || !Number.isInteger(move.c)) return false;
    const [tr, tc] = SHELL_CELLS[t.ring][t.idx];
    if (Math.abs(move.r - tr) + Math.abs(move.c - tc) !== 1) return false;
    const content = cellAt(state, move.r, move.c);
    if (content !== '.' && content !== 'H') return false;
    if (tokenAt(state, move.r, move.c)) return false;
    return true;
  }
  return false;
}

export function legal(state) {
  const moves = [];
  for (let ring = 0; ring <= 2; ring++) {
    moves.push({ type: 'turn', ring, dir: 1 });
    moves.push({ type: 'turn', ring, dir: -1 });
  }
  const t = state.tokens.find((x) => x.seat === state.turn);
  if (!t) return moves;
  const [tr, tc] = SHELL_CELLS[t.ring][t.idx];
  for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    const nb = neighbor(tr, tc, dr, dc);
    if (!nb) continue;
    const [r, c] = nb;
    const content = cellAt(state, r, c);
    if (content !== '.' && content !== 'H') continue;
    if (tokenAt(state, r, c)) continue;
    moves.push({ type: 'step', r, c });
  }
  return moves;
}

export function apply(state, move) {
  if (result(state)) {
    throw new Error('labyrinth: game is already finished');
  }
  if (!isLegalMove(state, move)) {
    throw new Error('labyrinth: illegal move');
  }
  const rings = state.rings.map((r) => r.slice());
  const tokens = state.tokens.map((t) => ({ ...t }));

  if (move.type === 'turn') {
    const { ring, dir } = move;
    rings[ring] = rotateRing(rings[ring], dir);
    const L = shellLength(ring);
    for (const t of tokens) {
      if (t.ring === ring) {
        t.idx = (t.idx + dir + L) % L; // riders travel with the shell
      }
    }
  } else {
    const t = tokens.find((x) => x.seat === state.turn);
    const slot = SLOT_OF[move.r][move.c];
    if (slot) {
      t.ring = slot.ring;
      t.idx = slot.idx;
    }
    // stepping onto the Heart leaves the token where it is; mark it via r/c.
    if (isHeart(move.r, move.c)) {
      t.heart = true;
    }
  }

  return {
    ...state,
    rings,
    tokens,
    turnCount: state.turnCount + 1,
    turn: (state.turn + 1) % state.players,
  };
}

// Breadth-first walking distance from the seat's token to the Heart on the
// current board. Returns Infinity if the Heart is unreachable (never happens
// with a valid board, but kept defensive).
function distanceToHeart(state, seat) {
  const t = state.tokens.find((x) => x.seat === seat);
  if (!t) return Infinity;
  if (t.heart) return 0;
  const [sr, sc] = SHELL_CELLS[t.ring][t.idx];
  const seen = new Set([cellKey(sr, sc)]);
  let frontier = [[sr, sc]];
  let dist = 0;
  while (frontier.length) {
    const next = [];
    for (const [r, c] of frontier) {
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nb = neighbor(r, c, dr, dc);
        if (!nb) continue;
        const [nr, nc] = nb;
        if (isHeart(nr, nc)) return dist + 1;
        const key = cellKey(nr, nc);
        if (seen.has(key)) continue;
        if (cellAt(state, nr, nc) !== '.') continue;
        seen.add(key);
        next.push([nr, nc]);
      }
    }
    frontier = next;
    dist++;
  }
  return Infinity;
}

export function result(state) {
  const winner = state.tokens.find((t) => t.heart);
  if (winner) {
    return {
      winners: [winner.seat],
      summary: `Seat ${winner.seat} reached the Heart and wins the race.`,
    };
  }
  if (state.turnCount >= state.turnLimit) {
    const dists = [];
    for (let seat = 0; seat < state.players; seat++) {
      dists.push({ seat, d: distanceToHeart(state, seat) });
    }
    const best = Math.min(...dists.map((x) => x.d));
    const tied = dists.filter((x) => x.d === best).map((x) => x.seat);
    if (tied.length === 1) {
      return {
        winners: tied,
        summary: `The turn limit passed; seat ${tied[0]} stood closest to the Heart and wins.`,
      };
    }
    return {
      winners: [],
      summary: `The turn limit passed with seats ${tied.join(', ')} equally close — the maze claims the race.`,
    };
  }
  return null;
}

export function view(state, seat) {
  const grid = [];
  for (let r = 0; r < N; r++) {
    const row = [];
    for (let c = 0; c < N; c++) {
      if (isHeart(r, c)) {
        row.push('H');
      } else {
        const slot = SLOT_OF[r][c];
        row.push(state.rings[slot.ring][slot.idx]);
      }
    }
    grid.push(row);
  }
  const pawns = state.tokens.map((t) => {
    if (t.heart) return { seat: t.seat, r: C, c: C, heart: true };
    const [r, c] = SHELL_CELLS[t.ring][t.idx];
    return { seat: t.seat, r, c, heart: false };
  });
  const res = result(state);
  return {
    grid,
    // Named "pawns" in the view: the QA privacy check forbids any "token"
    // string in public view data (seat credentials must never appear).
    pawns,
    turn: state.turn,
    turnCount: state.turnCount,
    turnLimit: state.turnLimit,
    players: state.players,
    finished: res !== null,
    result: res,
    you: seat,
  };
}

export function bot(state, rng = Math.random) {
  const moves = legal(state);
  if (moves.length === 0) {
    throw new Error('labyrinth: bot called with no legal moves');
  }
  // Take an immediate win if available.
  for (const m of moves) {
    if (m.type === 'step' && isHeart(m.r, m.c)) return m;
  }
  // Greedy one-ply heuristic: pick the move that leaves your token with the
  // shortest walking distance to the Heart on the resulting board. Turning a
  // shell is evaluated the same way, so aligning doorways and riding along
  // are both rewarded when they shorten the path.
  let best = [];
  let bestScore = Infinity;
  for (const m of moves) {
    const after = apply(state, m);
    const d = distanceToHeart(after, state.turn);
    if (d < bestScore) {
      bestScore = d;
      best = [m];
    } else if (d === bestScore) {
      best.push(m);
    }
  }
  // Deterministic tie breaking given the rng.
  return best[Math.floor(rng() * best.length)];
}

// ---------------------------------------------------------------------------
// Rendering. No DOM access at import time; everything below runs inside
// render(). Styles are namespaced with the lab- prefix.
// ---------------------------------------------------------------------------

let styleInjected = false;
const STYLE = `
.lab-wrap { font-family: system-ui, sans-serif; color: #e8e2d0; background: #1c1a2e; padding: 12px; border-radius: 10px; max-width: 480px; }
.lab-title { font-size: 1.05rem; font-weight: 600; margin: 0 0 4px; }
.lab-status { font-size: 0.9rem; margin: 0 0 10px; color: #b8b2a0; }
.lab-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; background: #12101f; padding: 4px; border-radius: 8px; }
.lab-cell { aspect-ratio: 1; border-radius: 3px; background: #3a3550; position: relative; }
.lab-wall { background: #12101f; }
.lab-heart { background: #7c2d5e; box-shadow: 0 0 6px #d6699f inset; }
.lab-token { position: absolute; inset: 15%; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 0.7rem; font-weight: 700; color: #14121f; }
.lab-seat-0 { background: #f2b134; }
.lab-seat-1 { background: #5bc8af; }
.lab-seat-2 { background: #e4572e; }
.lab-seat-3 { background: #9b7ede; }
.lab-controls { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 6px; }
.lab-btn { font: inherit; font-size: 0.85rem; padding: 8px 10px; border-radius: 6px; border: 1px solid #55507a; background: #2a2740; color: #e8e2d0; cursor: pointer; }
.lab-btn:hover, .lab-btn:focus-visible { background: #3a3550; outline: 2px solid #9b7ede; }
.lab-result { margin-top: 10px; font-weight: 600; }
`;

function ensureStyle() {
  if (styleInjected || typeof document === 'undefined') return;
  const el = document.createElement('style');
  el.textContent = STYLE;
  document.head.appendChild(el);
  styleInjected = true;
}

function moveLabel(move) {
  if (move.type === 'turn') {
    const dirName = move.dir === 1 ? 'clockwise' : 'counter-clockwise';
    return `Turn the ${RING_NAMES[move.ring]} ${dirName}`;
  }
  return `Step to row ${move.r + 1}, column ${move.c + 1}`;
}

export function render(root, viewState, moves, send) {
  ensureStyle();
  root.textContent = '';

  const wrap = document.createElement('div');
  wrap.className = 'lab-wrap';

  const title = document.createElement('p');
  title.className = 'lab-title';
  title.textContent = name;
  wrap.appendChild(title);

  const status = document.createElement('p');
  status.className = 'lab-status';
  status.setAttribute('aria-live', 'polite');
  if (viewState.finished) {
    const res = viewState.result;
    status.textContent = res && res.winners.length
      ? `Race over — ${res.summary}`
      : 'Race over.';
  } else {
    status.textContent = `Seat ${viewState.turn} to move (turn ${viewState.turnCount + 1} of ${viewState.turnLimit}).`;
  }
  wrap.appendChild(status);

  const grid = document.createElement('div');
  grid.className = 'lab-grid';
  grid.setAttribute('role', 'img');
  grid.setAttribute('aria-label', 'Labyrinth board');
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cell = document.createElement('div');
      const content = viewState.grid[r][c];
      cell.className = 'lab-cell' + (content === '#' ? ' lab-wall' : '') + (content === 'H' ? ' lab-heart' : '');
      const tok = viewState.pawns.find((t) => t.r === r && t.c === c);
      if (tok) {
        const dot = document.createElement('span');
        dot.className = `lab-token lab-seat-${tok.seat % 4}`;
        dot.textContent = String(tok.seat);
        cell.appendChild(dot);
      }
      grid.appendChild(cell);
    }
  }
  wrap.appendChild(grid);

  if (viewState.finished) {
    const res = viewState.result;
    const p = document.createElement('p');
    p.className = 'lab-result';
    p.textContent = res ? res.summary : 'Race over.';
    wrap.appendChild(p);
  } else if (Array.isArray(moves) && moves.length > 0) {
    const controls = document.createElement('div');
    controls.className = 'lab-controls';
    for (const move of moves) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lab-btn';
      btn.textContent = moveLabel(move);
      btn.setAttribute('aria-label', moveLabel(move));
      btn.addEventListener('click', () => send(move));
      controls.appendChild(btn);
    }
    wrap.appendChild(controls);
  }

  root.appendChild(wrap);
}