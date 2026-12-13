// Nine Men's Morris — original implementation for Table Sixteen.
//
// Rules (inline):
// - Two players, 9 pieces each, on 24 points (three concentric squares).
// - Placement phase: players alternately place pieces on empty points.
// - Forming a mill (three in a row along a line) lets the player remove one
//   opponent piece. Pieces in a mill cannot be removed unless every opponent
//   piece is in a mill.
// - Movement phase: after all 9 pieces are placed, players move a piece to an
//   adjacent empty point.
// - Flying: with exactly 3 pieces left, a player may move to ANY empty point.
// - A player loses when reduced to fewer than 3 pieces or when they have no
//   legal move on their turn.
// - Draw by threefold repetition of the same position (board, turn, hands).

export const id = 'mills';
export const name = "Nine Men's Morris";
export const min = 2;
export const max = 2;

const EMPTY = null;

// Point coordinates on a 7x7 logical grid: [x, y].
const POS = [
  [0, 0], [3, 0], [6, 0],            // 0..2   outer top
  [6, 3], [6, 6], [3, 6], [0, 6], [0, 3], // 3..7
  [1, 1], [3, 1], [5, 1],            // 8..10  middle top
  [5, 3], [5, 5], [3, 5], [1, 5], [1, 3], // 11..15
  [2, 2], [3, 2], [4, 2],            // 16..18 inner top
  [4, 3], [4, 4], [3, 4], [2, 4], [2, 3], // 19..23
];

// Adjacency per point.
const ADJ = [
  [1, 7],
  [0, 2, 4],
  [1, 3],
  [2, 4, 11],
  [3, 5],
  [4, 6, 13],
  [5, 7],
  [6, 0, 15],
  [9, 15],
  [8, 10, 1],
  [9, 11, 2],
  [10, 12, 3],
  [11, 13],
  [12, 14, 5],
  [13, 15],
  [14, 8, 7],
  [17, 23],
  [16, 18, 9],
  [17, 19, 10],
  [18, 20, 11],
  [19, 21],
  [20, 22, 13],
  [21, 23],
  [22, 16, 15],
];

// All 16 mills (lines of three).
const MILLS = [
  [0, 1, 2], [2, 3, 4], [4, 5, 6], [6, 7, 0],
  [8, 9, 10], [10, 11, 12], [12, 13, 14], [14, 15, 8],
  [16, 17, 18], [18, 19, 20], [20, 21, 22], [22, 23, 16],
  [1, 9, 17], [3, 11, 19], [5, 13, 21], [7, 15, 23],
];

// Mills containing each point (used by the bot for tie-breaking weight).
const DEGREE = ADJ.map(a => a.length);

function inMill(board, seat, point) {
  for (const m of MILLS) {
    if (m.includes(point) && m.every(i => board[i] === seat)) return true;
  }
  return false;
}

function onBoardCounts(state) {
  const c = [0, 0];
  for (const v of state.board) if (v === 0 || v === 1) c[v]++;
  return c;
}

function keyOf(state) {
  return state.board.map(v => (v === EMPTY ? '.' : String(v))).join('')
    + '|' + state.turn
    + '|' + state.hand.join(',')
    + '|' + (state.pendingRemoval ? 'r' : '-');
}

function phaseOf(state, seat) {
  if (state.hand[seat] > 0) return 'placing';
  return onBoardCounts(state)[seat] === 3 ? 'flying' : 'moving';
}

function removalTargets(state, seat) {
  const opp = 1 - seat;
  const all = [];
  const free = [];
  for (let p = 0; p < 24; p++) {
    if (state.board[p] === opp) {
      all.push(p);
      if (!inMill(state.board, opp, p)) free.push(p);
    }
  }
  return free.length > 0 ? free : all;
}

// Legal moves for the current seat without terminal checking.
function legalMoves(state) {
  const seat = state.turn;
  if (state.pendingRemoval) {
    return removalTargets(state, seat).map(p => ({ type: 'remove', point: p }));
  }
  if (state.hand[seat] > 0) {
    const out = [];
    for (let p = 0; p < 24; p++) {
      if (state.board[p] === EMPTY) out.push({ type: 'place', point: p });
    }
    return out;
  }
  const fly = onBoardCounts(state)[seat] === 3;
  const out = [];
  for (let from = 0; from < 24; from++) {
    if (state.board[from] !== seat) continue;
    const tos = fly
      ? Array.from({ length: 24 }, (_, i) => i).filter(p => state.board[p] === EMPTY)
      : ADJ[from].filter(p => state.board[p] === EMPTY);
    for (const to of tos) out.push({ type: 'move', from, to });
  }
  return out;
}

export function create(n, _rng = Math.random) {
  if (n !== min || n !== max) {
    throw new Error(`mills supports exactly ${min} players`);
  }
  const state = {
    players: 2,
    turn: 0,
    board: Array(24).fill(EMPTY),
    hand: [9, 9],
    pendingRemoval: false,
    plies: 0,
    lastMove: null,
    history: [],
    // Note: state must stay JSON-serializable, so the rng parameter is not
    // stored; the deterministic bot uses the rng passed to bot(state, rng).
  };
  state.history.push(keyOf(state));
  return state;
}

export function legal(state) {
  if (result(state)) return [];
  return legalMoves(state);
}

function sameMove(a, b) {
  if (!a || !b || a.type !== b.type) return false;
  if (a.type === 'place' || a.type === 'remove') return a.point === b.point;
  return a.from === b.from && a.to === b.to;
}

export function apply(state, move) {
  if (!move || typeof move !== 'object') throw new Error('invalid move');
  if (result(state)) throw new Error('game is already over');
  if (!legalMoves(state).some(m => sameMove(m, move))) {
    throw new Error('illegal move');
  }
  const seat = state.turn;
  const opp = 1 - seat;
  const next = {
    ...state,
    board: state.board.slice(),
    hand: state.hand.slice(),
    history: state.history.slice(),
    lastMove: { ...move },
  };
  if (move.type === 'place') {
    next.board[move.point] = seat;
    next.hand[seat] -= 1;
    next.pendingRemoval = inMill(next.board, seat, move.point);
  } else if (move.type === 'move') {
    next.board[move.from] = EMPTY;
    next.board[move.to] = seat;
    next.pendingRemoval = inMill(next.board, seat, move.to);
  } else {
    next.board[move.point] = EMPTY;
    next.pendingRemoval = false;
  }
  if (!next.pendingRemoval) next.turn = opp;
  next.plies = state.plies + 1;
  next.history.push(keyOf(next));
  return next;
}

export function result(state) {
  // Material victory: fewer than three total pieces left.
  const counts = onBoardCounts(state);
  for (let s = 0; s < 2; s++) {
    if (counts[s] + state.hand[s] < 3) {
      return { winners: [1 - s], summary: `Player ${s + 1} was reduced below three pieces.` };
    }
  }
  // Threefold repetition draw.
  const seen = new Map();
  for (const k of state.history) seen.set(k, (seen.get(k) || 0) + 1);
  for (const c of seen.values()) {
    if (c >= 3) {
      return { winners: [], summary: 'Draw by threefold repetition.' };
    }
  }
  // No legal moves on your turn loses.
  if (legalMoves(state).length === 0) {
    return { winners: [1 - state.turn], summary: `Player ${state.turn + 1} has no legal move.` };
  }
  return null;
}

export function view(state, seat) {
  const counts = onBoardCounts(state);
  return {
    board: state.board.slice(),
    hand: state.hand.slice(),
    onBoard: counts.slice(),
    phase: [phaseOf(state, 0), phaseOf(state, 1)],
    turn: state.turn,
    removalPending: state.pendingRemoval,
    lastMove: state.lastMove ? { ...state.lastMove } : null,
    result: result(state),
    you: seat,
  };
}

// ---------- bot ----------

// Count "open twos": lines with two own pieces and one empty point.
function threats(board, seat) {
  let t = 0;
  for (const m of MILLS) {
    let own = 0;
    let empty = 0;
    for (const i of m) {
      if (board[i] === seat) own++;
      else if (board[i] === EMPTY) empty++;
    }
    if (own === 2 && empty === 1) t++;
  }
  return t;
}

function scorePlacementOrMove(state, mv, rand) {
  const seat = state.turn;
  const opp = 1 - seat;
  const b = state.board.slice();
  let dest;
  if (mv.type === 'place') {
    b[mv.point] = seat;
    dest = mv.point;
  } else {
    b[mv.from] = EMPTY;
    b[mv.to] = seat;
    dest = mv.to;
  }
  let s = rand() * 10; // deterministic tie-break jitter
  if (inMill(b, seat, dest)) s += 1000; // form a mill now
  const before = threats(state.board, opp);
  const after = threats(b, opp);
  s += (before - after) * 150; // block opponent threats
  const own = threats(b, seat);
  if (own >= 2) s += 100 * (own - 1); // forks create double threats
  // Do not gift the opponent an immediate mill next turn.
  const reply = threats(b, opp);
  if (reply > 0) s -= 40 * reply;
  s += DEGREE[dest] * 5; // slightly prefer well-connected points
  return s;
}

function scoreRemoval(state, mv, rand) {
  const opp = 1 - state.turn;
  const p = mv.point;
  const b = state.board.slice();
  b[p] = EMPTY;
  let s = rand() * 10;
  const before = threats(state.board, opp);
  const after = threats(b, opp);
  s += (before - after) * 200; // remove pieces feeding opponent mills
  s += DEGREE[p] * 5;
  // Prefer removing pieces that sit on many mill lines.
  let lines = 0;
  for (const m of MILLS) {
    if (m.includes(p) && m.filter(i => b[i] === opp).length >= 1) lines++;
  }
  s += lines * 10;
  return s;
}

export function bot(state, rng = Math.random) {
  const moves = legal(state);
  if (moves.length === 0) return null;
  const rand = typeof rng === 'function' ? rng : Math.random;
  let best = -Infinity;
  let candidates = [];
  for (const mv of moves) {
    const s = mv.type === 'remove'
      ? scoreRemoval(state, mv, rand)
      : scorePlacementOrMove(state, mv, rand);
    if (s > best + 1e-9) {
      best = s;
      candidates = [mv];
    } else if (Math.abs(s - best) <= 1e-9) {
      candidates.push(mv);
    }
  }
  return candidates[Math.floor(rand() * candidates.length)];
}

// ---------- rendering ----------

const CSS = `
.mm-wrap{font-family:system-ui,sans-serif;color:#2b2b2b;max-width:520px;margin:0 auto}
.mm-status{display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center;margin-bottom:.5rem;font-size:.95rem}
.mm-badge{background:#eef2f7;border:1px solid #c9d4e0;border-radius:999px;padding:.15rem .6rem}
.mm-board{position:relative;width:100%;aspect-ratio:1/1;background:#f6efe0;border:2px solid #8a6d3b;border-radius:8px}
.mm-lines{position:absolute;inset:6%;width:88%;height:88%;pointer-events:none}
.mm-grid{position:absolute;inset:0;display:grid;grid-template-columns:repeat(7,1fr);grid-template-rows:repeat(7,1fr)}
.mm-cell{display:flex;align-items:center;justify-content:center;background:none;border:none;padding:0;margin:0}
.mm-dot{width:18%;height:18%;border-radius:50%;background:#8a6d3b;opacity:.45}
.mm-piece{width:74%;height:74%;border-radius:50%;border:2px solid #333;box-shadow:0 1px 2px rgba(0,0,0,.35)}
.mm-p0{background:#264653}
.mm-p1{background:#e9c46a}
.mm-cell:not(:disabled){cursor:pointer}
.mm-cell:not(:disabled):hover .mm-dot,.mm-cell:not(:disabled):focus-visible .mm-dot{opacity:1;transform:scale(1.4)}
.mm-cell:focus-visible{outline:3px solid #1d6fa5;outline-offset:-2px;border-radius:6px}
.mm-cell:disabled{cursor:default}
.mm-cell.mm-sel{outline:3px solid #1d6fa5;outline-offset:-2px;border-radius:6px}
.mm-cell.mm-target .mm-dot{opacity:1;transform:scale(1.6);background:#1d6fa5}
.mm-hint{margin-top:.5rem;font-size:.9rem;min-height:1.2em}
@media (max-width:420px){.mm-status{font-size:.85rem}}
`;

const LINKS = [
  [0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 0],
  [8, 9], [9, 10], [10, 11], [11, 12], [12, 13], [13, 14], [14, 15], [15, 8],
  [16, 17], [17, 18], [18, 19], [19, 20], [20, 21], [21, 22], [22, 23], [23, 16],
  [1, 9], [9, 17], [3, 11], [11, 19], [5, 13], [13, 21], [7, 15], [15, 23],
];

const STYLE_ID = 'mm-style';

function ensureStyle(doc) {
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.appendChild(style);
}

function moveKey(mv) {
  if (mv.type === 'place') return `place:${mv.point}`;
  if (mv.type === 'remove') return `remove:${mv.point}`;
  return `move:${mv.from}:${mv.to}`;
}

export function render(root, view, moves, send) {
  const doc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc) throw new Error('render requires a DOM');
  ensureStyle(doc);

  const el = (tag, cls) => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    return e;
  };

  root.textContent = '';

  const wrap = el('div', 'mm-wrap');
  const status = el('div', 'mm-status');
  const res = view.result;
  const seatName = s => `Player ${s + 1}`;

  const turnBadge = el('span', 'mm-badge');
  if (res) {
    turnBadge.textContent = res.winners.length === 0
      ? `Draw — ${res.summary}`
      : `${seatName(res.winners[0])} wins — ${res.summary}`;
  } else if (view.removalPending) {
    turnBadge.textContent = `${seatName(view.turn)}: remove an opponent piece`;
  } else {
    turnBadge.textContent = `${seatName(view.turn)}'s turn (${view.phase[view.turn]})`;
  }
  status.appendChild(turnBadge);
  for (let s = 0; s < 2; s++) {
    const b = el('span', 'mm-badge');
    b.textContent = `P${s + 1}: ${view.onBoard[s]} on board, ${view.hand[s]} in hand`;
    status.appendChild(b);
  }
  wrap.appendChild(status);

  // Board: SVG lines + grid of buttons.
  const board = el('div', 'mm-board');
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS
    ? doc.createElementNS(svgNS, 'svg')
    : el('svg');
  svg.setAttribute('class', 'mm-lines');
  svg.setAttribute('viewBox', '0 0 6 6');
  svg.setAttribute('aria-hidden', 'true');
  for (const [a, bpt] of LINKS) {
    const line = doc.createElementNS
      ? doc.createElementNS(svgNS, 'line')
      : el('line');
    line.setAttribute('x1', String(POS[a][0]));
    line.setAttribute('y1', String(POS[a][1]));
    line.setAttribute('x2', String(POS[bpt][0]));
    line.setAttribute('y2', String(POS[bpt][1]));
    line.setAttribute('stroke', '#8a6d3b');
    line.setAttribute('stroke-width', '0.06');
    svg.appendChild(line);
  }
  board.appendChild(svg);

  const grid = el('div', 'mm-grid');
  const placeAt = new Map(moves.filter(m => m.type === 'place').map(m => [m.point, m]));
  const removeAt = new Map(moves.filter(m => m.type === 'remove').map(m => [m.point, m]));
  const moveFroms = new Map(); // from -> [{to, move}]
  for (const m of moves) {
    if (m.type === 'move') {
      if (!moveFroms.has(m.from)) moveFroms.set(m.from, []);
      moveFroms.get(m.from).push({ to: m.to, move: m });
    }
  }
  const destSet = new Set(moves.filter(m => m.type === 'move').map(m => m.to));
  const cellAt = new Map();
  for (let p = 0; p < 24; p++) cellAt.set(`${POS[p][1]},${POS[p][0]}`, p);

  let selectedFrom = null; // two-step move selection
  const buttons = new Array(24);

  const clearSelection = () => {
    for (let p = 0; p < 24; p++) {
      if (buttons[p]) buttons[p].classList.remove('mm-sel', 'mm-target');
    }
  };
  const applySelection = () => {
    clearSelection();
    if (selectedFrom === null) return;
    buttons[selectedFrom].classList.add('mm-sel');
    for (const { to } of moveFroms.get(selectedFrom) || []) {
      buttons[to].classList.add('mm-target');
    }
  };

  for (let y = 0; y < 7; y++) {
    for (let x = 0; x < 7; x++) {
      const p = cellAt.get(`${y},${x}`);
      if (p === undefined) {
        grid.appendChild(el('div', 'mm-spacer'));
        continue;
      }
      const owner = view.board[p];
      const btn = el('button', 'mm-cell');
      btn.type = 'button';
      btn.setAttribute('data-point', String(p));
      let desc = `Point ${p + 1}`;
      if (owner === EMPTY) {
        btn.appendChild(el('span', 'mm-dot'));
        desc += ', empty';
      } else {
        btn.appendChild(el('span', `mm-piece mm-p${owner}`));
        desc += `, ${seatName(owner)} piece`;
      }

      // Which action (if any) does tapping this point perform right now?
      const handler = () => {
        if (placeAt.has(p)) {
          send(placeAt.get(p));
          return;
        }
        if (view.removalPending && removeAt.has(p)) {
          send(removeAt.get(p));
          return;
        }
        if (selectedFrom !== null) {
          const hit = (moveFroms.get(selectedFrom) || []).find(t => t.to === p);
          if (hit) {
            send(hit.move);
            return;
          }
        }
        if (!view.removalPending && moveFroms.has(p)) {
          selectedFrom = selectedFrom === p ? null : p;
          applySelection();
          desc = `Point ${p + 1}, selected for movement`;
          btn.setAttribute('aria-label', desc);
          return;
        }
      };
      const actionable = placeAt.has(p)
        || (view.removalPending && removeAt.has(p))
        || (!view.removalPending && (moveFroms.has(p) || destSet.has(p)));
      btn.disabled = !actionable;
      if (actionable) btn.addEventListener('click', handler);
      buttons[p] = btn;
      btn.setAttribute('aria-label', desc);
      grid.appendChild(btn);
    }
  }
  board.appendChild(grid);
  wrap.appendChild(board);

  const hint = el('div', 'mm-hint');
  if (res) {
    hint.textContent = res.winners.length === 0
      ? 'The game is a draw. Start a rematch to play again.'
      : `${seatName(res.winners[0])} won the game.`;
  } else if (moves.length === 0) {
    hint.textContent = 'Waiting for the other player…';
  } else if (view.removalPending) {
    hint.textContent = 'Mill formed! Tap a highlighted opponent piece to remove it.';
  } else {
    hint.textContent = 'Tap an empty point or one of your pieces, then a destination.';
  }
  wrap.appendChild(hint);

  root.appendChild(wrap);
}