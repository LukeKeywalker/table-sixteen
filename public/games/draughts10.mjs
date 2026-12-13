// International Draughts (10x10) — original implementation for the Table Sixteen hub.
// Rules (provided inline, original wording):
//  - 10x10 board, dark squares only. Each of the 2 players has 20 men on their
//    first four rows. Player seat 0 sits at the bottom (rows 6-9) and moves up;
//    seat 1 sits at the top (rows 0-3) and moves down.
//  - Men step one square diagonally forward. Men capture one square diagonally
//    in ANY of the four directions by jumping an adjacent enemy man/king onto an
//    empty square directly behind it.
//  - Kings ("flyers") slide any distance along diagonals and capture from
//    distance: they may jump one enemy piece that is first in the line and land
//    on ANY empty square between the jumper and the captured piece.
//  - Captures are compulsory. Capturing chains must be continued as long as
//    another capture is available from the landing square.
//  - Majority rule: when several capture sequences exist, ONLY sequences that
//    capture the greatest number of pieces are legal. Men and kings are equal.
//  - A captured piece stays on the board as a blocker until the move ends and
//    may never be captured twice in the same move.
//  - A man reaching its crowning row is crowned. If it arrives mid-capture and
//    the sequence continues, it keeps moving as a man (FMJD convention); it is
//    crowned only if the sequence ends on the crowning row.
//  - Win: capture every opposing piece. Draw: 60 consecutive moves without a
//    capture (quiet-move limit), or both sides reduced to nothing.

export const id = "draughts10";
export const name = "International Draughts";
export const min = 2;
export const max = 2;

const SIZE = 10;
// Piece codes: 0 empty; 1 seat0 man, 2 seat0 king, 3 seat1 man, 4 seat1 king.
const EMPTY = 0;
const seatOf = (code) => (code === 1 || code === 2 ? 0 : 1);
const isKingCode = (code) => code === 2 || code === 4;
const crowningRow = (seat) => (seat === 0 ? 0 : SIZE - 1);
const isDark = (r, c) => (r + c) % 2 === 1;
const inBoard = (r, c) => r >= 0 && r < SIZE && c >= 0 && c < SIZE;
const DIRS = [
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
];
const key = (r, c) => r * SIZE + c;

export function create(n, rng = Math.random) {
  if (n !== min && n !== max) throw new Error(`draughts10 supports ${min} players only`);
  const board = Array.from({ length: SIZE }, () => Array(SIZE).fill(EMPTY));
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (!isDark(r, c)) continue;
      if (r <= 3) board[r][c] = 3; // seat 1 men, top four rows
      else if (r >= 6) board[r][c] = 1; // seat 0 men, bottom four rows
    }
  }
  void rng; // starting side is fixed (seat 0) for determinism
  return {
    turn: 0,
    board,
    capturedBy: [0, 0], // pieces captured BY each seat
    moveNo: 0,
    quietMoves: 0, // moves since last capture (draw detector)
  };
}

function forwardDirs(seat) {
  return seat === 0 ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]];
}

// All capture continuations available from (r,c). Captured squares are tracked
// in `taken`; captured pieces remain physical blockers on the static board.
function captureTargets(board, r, c, code, taken) {
  const king = isKingCode(code);
  const seat = seatOf(code);
  const out = [];
  for (const [dr, dc] of DIRS) {
    if (king) {
      const lands = [];
      let rr = r + dr;
      let cc = c + dc;
      while (inBoard(rr, cc)) {
        const cell = board[rr][cc];
        if (cell === EMPTY) {
          lands.push([rr, cc]);
        } else {
          if (seatOf(cell) !== seat && !taken.has(key(rr, cc))) {
            for (const [lr, lc] of lands) out.push({ land: [lr, lc], cap: [rr, cc] });
          }
          break;
        }
        rr += dr;
        cc += dc;
      }
    } else {
      const rr = r + dr;
      const cc = c + dc;
      const lr = r + 2 * dr;
      const lc = c + 2 * dc;
      if (
        inBoard(lr, lc) &&
        board[rr][cc] !== EMPTY &&
        seatOf(board[rr][cc]) !== seat &&
        !taken.has(key(rr, cc)) &&
        board[lr][lc] === EMPTY
      ) {
        out.push({ land: [lr, lc], cap: [rr, cc] });
      }
    }
  }
  return out;
}

function collectSequences(board, r, c, code, seat) {
  const out = [];
  const taken = new Set();
  const path = [];
  const caps = [];
  const dfs = (rr, cc) => {
    const opts = captureTargets(board, rr, cc, code, taken);
    if (opts.length === 0) {
      if (caps.length > 0) out.push({ from: [r, c], path: path.slice(), caps: caps.slice() });
      return;
    }
    for (const o of opts) {
      taken.add(key(o.cap[0], o.cap[1]));
      path.push(o.land);
      caps.push(o.cap);
      dfs(o.land[0], o.land[1]);
      path.pop();
      caps.pop();
      taken.delete(key(o.cap[0], o.cap[1]));
    }
  };
  dfs(r, c);
  return out;
}

export function legal(state) {
  const seat = state.turn;
  const board = state.board;
  const seqs = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const code = board[r][c];
      if (code !== EMPTY && seatOf(code) === seat) seqs.push(...collectSequences(board, r, c, code, seat));
    }
  }
  if (seqs.length > 0) {
    // Majority rule: keep only sequences capturing the most pieces.
    let maxLen = 0;
    for (const s of seqs) maxLen = Math.max(maxLen, s.caps.length);
    const moves = [];
    for (const s of seqs) {
      if (s.caps.length !== maxLen) continue;
      moves.push({ from: s.from, steps: s.path, captured: s.caps });
    }
    return moves;
  }
  // Quiet moves.
  const moves = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const code = board[r][c];
      if (code === EMPTY || seatOf(code) !== seat) continue;
      if (isKingCode(code)) {
        for (const [dr, dc] of DIRS) {
          let rr = r + dr;
          let cc = c + dc;
          while (inBoard(rr, cc) && board[rr][cc] === EMPTY) {
            moves.push({ from: [r, c], steps: [[rr, cc]], captured: [] });
            rr += dr;
            cc += dc;
          }
        }
      } else {
        for (const [dr, dc] of forwardDirs(seat)) {
          const rr = r + dr;
          const cc = c + dc;
          if (inBoard(rr, cc) && board[rr][cc] === EMPTY) {
            moves.push({ from: [r, c], steps: [[rr, cc]], captured: [] });
          }
        }
      }
    }
  }
  return moves;
}

function eqMove(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function apply(state, move) {
  if (!state || typeof state !== "object") throw new Error("invalid state");
  if (result(state) !== null) throw new Error("game already finished");
  const moves = legal(state);
  if (!moves.some((m) => eqMove(m, move))) throw new Error("illegal move");
  const seat = state.turn;
  const board = state.board.map((row) => row.slice());
  const code = board[move.from[0]][move.from[1]];
  const steps = move.steps;
  const last = steps[steps.length - 1];
  board[move.from[0]][move.from[1]] = EMPTY;
  for (const [cr, cc] of move.captured) board[cr][cc] = EMPTY;
  // Crowning: men that END the move on their crowning row become kings.
  let endCode = code;
  if (!isKingCode(code) && last[0] === crowningRow(seat)) {
    endCode = code + 1; // man code + 1 = its king code (1->2, 3->4)
  }
  board[last[0]][last[1]] = endCode;
  return {
    turn: 1 - seat,
    board,
    capturedBy: [
      state.capturedBy[0] + (seat === 0 ? move.captured.length : 0),
      state.capturedBy[1] + (seat === 1 ? move.captured.length : 0),
    ],
    moveNo: state.moveNo + 1,
    quietMoves: move.captured.length > 0 ? 0 : state.quietMoves + 1,
  };
}

export function result(state) {
  let count = [0, 0];
  for (const row of state.board) {
    for (const code of row) {
      if (code !== EMPTY) count[seatOf(code)]++;
    }
  }
  if (count[0] === 0 && count[1] === 0) {
    return { winners: [], summary: "Draw: both sides have no pieces left." };
  }
  if (count[1] === 0) {
    return { winners: [0], summary: "Seat 1 won by capturing every opposing piece." };
  }
  if (count[0] === 0) {
    return { winners: [1], summary: "Seat 0 won by capturing every opposing piece." };
  }
  if (state.quietMoves >= 60) {
    return { winners: [], summary: "Draw: 60 moves passed without a capture." };
  }
  return null;
}

export function view(state, seat) {
  const res = result(state);
  return {
    board: state.board.map((row) => row.slice()),
    turn: state.turn,
    seat,
    capturedBy: state.capturedBy.slice(),
    moveNo: state.moveNo,
    result: res,
  };
}

const QUIET_LIMIT = 60;
export { QUIET_LIMIT };

export function bot(state, rng = Math.random) {
  const moves = legal(state);
  if (moves.length === 0) return null;
  if (result(state) !== null) return null;
  const seat = state.turn;
  let best = null;
  let bestScore = -Infinity;
  for (const move of moves) {
    const next = apply(state, move);
    const [fr, fc] = move.from;
    const [lr, lc] = move.steps[move.steps.length - 1];
    const code = state.board[fr][fc];
    let score = 0;
    // Captures (all legal capture moves already tie on count; keep small weight).
    score += move.captured.length * 1.5;
    // Crowning.
    if (!isKingCode(code) && lr === crowningRow(seat)) score += 3;
    // Advancement of men toward the crowning row.
    if (!isKingCode(code) && move.captured.length === 0) {
      const adv = seat === 0 ? SIZE - 1 - lr : lr;
      score += 0.08 * adv;
    }
    // Slight preference for central columns.
    score += 0.03 * (4.5 - Math.abs(lc - 4.5));
    // Threat: penalise landing on a square an enemy piece can capture next turn.
    let threatened = false;
    for (let r = 0; r < SIZE && !threatened; r++) {
      for (let c = 0; c < SIZE && !threatened; c++) {
        const cell = next.board[r][c];
        if (cell === EMPTY || seatOf(cell) === seat) continue;
        for (const o of captureTargets(next.board, r, c, cell, new Set())) {
          if (o.land[0] === lr && o.land[1] === lc) {
            threatened = true;
            break;
          }
        }
      }
    }
    if (threatened) score -= 1.0;
    // Deterministic tie breaking driven by rng.
    score += rng() * 0.005;
    if (score > bestScore) {
      bestScore = score;
      best = move;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Rendering. No DOM access at import time.
// ---------------------------------------------------------------------------

let stylesInjected = false;
const CSS = `
.d10-wrap { --d10-dark: #6d4c3d; --d10-light: #d7bfa3; --d10-p0: #f5f0e6; --d10-p1: #2b2b33;
  font-family: system-ui, sans-serif; color: #222; max-width: 620px; }
.d10-status { margin: 0 0 8px; font-weight: 600; min-height: 1.4em; }
.d10-meta { margin: 0 0 8px; font-size: 0.85em; color: #555; }
.d10-board { display: grid; grid-template-columns: repeat(10, 1fr); aspect-ratio: 1;
  border: 4px solid #4a3226; border-radius: 6px; overflow: hidden; touch-action: manipulation; }
.d10-cell { aspect-ratio: 1; display: flex; align-items: center; justify-content: center;
  padding: 0; border: 0; font-size: clamp(10px, 3.2vw, 22px); position: relative; }
.d10-lightcell { background: var(--d10-light); }
.d10-darkcell { background: var(--d10-dark); cursor: pointer; }
.d10-darkcell:disabled { cursor: default; }
.d10-darkcell:focus-visible { outline: 3px solid #ffd54f; outline-offset: -3px; z-index: 2; }
.d10-piece { width: 82%; height: 82%; border-radius: 50%; display: flex; align-items: center;
  justify-content: center; box-shadow: 0 2px 3px rgba(0,0,0,.4); }
.d10-piece-0 { background: var(--d10-p0); color: #6d4c3d; border: 2px solid #b09877; }
.d10-piece-1 { background: var(--d10-p1); color: #ffd54f; border: 2px solid #000; }
.d10-king::after { content: "\\265B"; font-size: 0.9em; }
.d10-sel { box-shadow: inset 0 0 0 4px #ffd54f; }
.d10-target::after { content: ""; position: absolute; width: 26%; height: 26%; border-radius: 50%;
  background: rgba(255, 213, 79, .85); }
.d10-captarget::after { content: ""; position: absolute; inset: 8%; border-radius: 50%;
  border: 3px dashed #ff7043; }
@media (max-width: 420px) { .d10-board { border-width: 2px; } }
`;

function ensureStyles(doc) {
  if (stylesInjected || !doc || typeof doc.createElement !== "function") return;
  const st = doc.createElement("style");
  st.textContent = CSS;
  (doc.head || doc.documentElement || doc.body).appendChild(st);
  stylesInjected = true;
}

export function render(root, viewData, moves, send) {
  if (!root) throw new Error("render: root required");
  const doc = root.ownerDocument || (typeof document !== "undefined" ? document : null);
  ensureStyles(doc);
  root.textContent = "";

  const seat = viewData.seat;
  const flip = seat === 1; // seat 1 sees the board from the top
  const wrap = doc.createElement("div");
  wrap.className = "d10-wrap";

  const status = doc.createElement("p");
  status.className = "d10-status";
  status.setAttribute("role", "status");
  if (!moves || moves.length === 0) {
    status.textContent =
      viewData.result != null ? "Game over." : `Spectating — seat ${viewData.turn + 1} to move.`;
  } else if (viewData.turn === seat) {
    status.textContent = "Your move.";
  } else {
    status.textContent = `Waiting for seat ${viewData.turn + 1}...`;
  }
  wrap.appendChild(status);

  const meta = doc.createElement("p");
  meta.className = "d10-meta";
  meta.textContent = `Move ${viewData.moveNo} · captured — seat 1: ${viewData.capturedBy[0]}, seat 2: ${viewData.capturedBy[1]}`;
  wrap.appendChild(meta);

  const grid = doc.createElement("div");
  grid.className = "d10-board";

  // Interaction state.
  let sel = null; // {from:[r,c], stepIndex:number, cands:[move,...]}

  const rowOrder = [];
  for (let i = 0; i < SIZE; i++) rowOrder.push(flip ? SIZE - 1 - i : i);

  const cells = new Map(); // "r,c" -> button

  const refreshHighlights = () => {
    for (const [k, btn] of cells) {
      btn.classList.remove("d10-sel", "d10-target", "d10-captarget");
    }
    if (!sel) return;
    const selKey = `${sel.from[0]},${sel.from[1]}`;
    const selBtn = cells.get(selKey);
    if (selBtn) selBtn.classList.add("d10-sel");
    for (const m of sel.cands) {
      if (sel.stepIndex >= m.steps.length) continue;
      const [tr, tc] = m.steps[sel.stepIndex];
      const btn = cells.get(`${tr},${tc}`);
      if (!btn) continue;
      btn.classList.add(m.captured.length > 0 && isCaptureStep(m, sel.stepIndex) ? "d10-captarget" : "d10-target");
    }
  };

  const isCaptureStep = (m, i) => {
    // A step is a capture step if some captured piece lies on the jump segment.
    // Simple heuristic: compare against the move's captured list order.
    return m.captured.length > 0;
  };

  const resetSelection = () => {
    sel = null;
    refreshHighlights();
  };

  const startOrAdvance = (r, c) => {
    const interactive = moves && moves.length > 0 && viewData.turn === seat && viewData.result == null;
    if (!interactive) return;
    const code = viewData.board[r][c];
    if (!sel) {
      // Begin selection from one of our pieces that has a legal move.
      if (code === EMPTY || seatOf(code) !== seat) return;
      const cands = (moves || []).filter((m) => m.from[0] === r && m.from[1] === c);
      if (cands.length === 0) return;
      sel = { from: [r, c], stepIndex: 0, cands };
      refreshHighlights();
      return;
    }
    // Advance along the selected path.
    const next = sel.cands.filter((m) => {
      if (sel.stepIndex >= m.steps.length) return false;
      const [sr, sc] = m.steps[sel.stepIndex];
      return sr === r && sc === c;
    });
    if (next.length === 0) {
      resetSelection();
      // Allow immediate re-selection on a friendly piece.
      if (code !== EMPTY && seatOf(code) === seat) {
        const cands = (moves || []).filter((m) => m.from[0] === r && m.from[1] === c);
        if (cands.length > 0) {
          sel = { from: [r, c], stepIndex: 0, cands };
          refreshHighlights();
        }
      }
      return;
    }
    sel.cands = next;
    sel.stepIndex++;
    // Any candidate whose path is complete gets committed.
    const done = next.find((m) => sel.stepIndex === m.steps.length);
    if (done) {
      const move = done;
      sel = null;
      send(move);
      return;
    }
    refreshHighlights();
  };

  for (const r of rowOrder) {
    for (let c = 0; c < SIZE; c++) {
      const dark = isDark(r, c);
      const btn = doc.createElement(dark ? "button" : "div");
      btn.className = `d10-cell ${dark ? "d10-darkcell" : "d10-lightcell"}`;
      if (dark) {
        btn.type = "button";
        const code = viewData.board[r][c];
        const interactive = moves && moves.length > 0 && viewData.turn === seat && viewData.result == null;
        btn.disabled = !interactive;
        btn.addEventListener("click", () => startOrAdvance(r, c));
        if (code !== EMPTY) {
          const piece = doc.createElement("span");
          piece.className = `d10-piece d10-piece-${seatOf(code)}${isKingCode(code) ? " d10-king" : ""}`;
          btn.appendChild(piece);
        }
        const colName = String.fromCharCode(97 + c);
        const rowNum = flip ? r + 1 : SIZE - r;
        const label = code === EMPTY ? "empty" : `${seatOf(code) === 0 ? "seat 1" : "seat 2"} ${isKingCode(code) ? "king" : "man"}`;
        btn.setAttribute("aria-label", `Square ${colName}${rowNum}, ${label}`);
      } else {
        btn.setAttribute("aria-hidden", "true");
      }
      cells.set(`${r},${c}`, btn);
      grid.appendChild(btn);
    }
  }
  wrap.appendChild(grid);
  root.appendChild(wrap);
  refreshHighlights();
}