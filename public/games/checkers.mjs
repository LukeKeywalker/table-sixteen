// Checkers — English draughts (American checkers) on an 8x8 board.
// Original implementation for Table Sixteen. No commercial boards or assets.
//
// Rules (inline, per the shared contract):
// - Two seats. Seat 0 ("Black") starts on rows 0-2 and moves DOWN the board.
//   Seat 1 ("Red") starts on rows 5-7 and moves UP. Black moves first.
// - Pieces (men) move one square diagonally forward onto an empty dark square.
// - A man captures by jumping an adjacent enemy man diagonally onto the empty
//   square immediately beyond. Captures are FORCED: if any capture exists for
//   the side to move, only captures are legal.
// - Chains: after a jump, the same piece must keep jumping while any further
//   jump is available; the player may choose among capture chains (there is no
//   majority-capture requirement in English draughts). A piece may be jumped
//   only once per move, and a landing square must be empty.
// - Crowning: a man reaching its far row becomes a king. If a man is crowned
//   mid-chain the turn ends immediately (it does not continue as a king).
//   Kings move and capture in all four diagonal directions.
// - A side wins when the opponent has no pieces left or no legal move.
// - Draw: 40 consecutive plies pass with no capture and no man advance.
//
// Board encoding: flat array of 64 numbers, row-major (index = row*8+col).
//   0 empty | 1 seat0 man | 2 seat0 king | 3 seat1 man | 4 seat1 king
// Move encoding (JSON): { from: number, path: number[] } where path lists the
//   landing squares; path.length === 1 is a simple move, >= 2 a capture chain.
//   Example: { from: 18, path: [0, 4] } jumps 18->0 then 0->4.

export const id = "checkers";
export const name = "Checkers";
export const min = 2;
export const max = 2;

export const rules =
  "English draughts on 8x8. Men move one square diagonally forward; " +
  "captures are forced and chains must be completed. A man reaching the far " +
  "row is crowned a king (crowning mid-chain ends the turn). Kings move in all " +
  "four diagonal directions. Win by capturing every enemy piece or leaving the " +
  "opponent without a legal move. Draw after 40 plies with no capture and no " +
  "man advance.";

const SIZE = 8;
const PLIES = SIZE * SIZE;
const DRAW_PLIES = 40;

const EMPTY = 0;
const MAN = [1, 3]; // seat 0 man, seat 1 man
const KING = [2, 4]; // seat 0 king, seat 1 king
const NAMES = ["Black", "Red"];
const ALL_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

const sq = (r, c) => r * SIZE + c;
const rowOf = (i) => (i / SIZE) | 0;
const colOf = (i) => i % SIZE;
const inBoard = (r, c) => r >= 0 && r < SIZE && c >= 0 && c < SIZE;
const seatOf = (p) => (p === 1 || p === 2 ? 0 : p === 3 || p === 4 ? 1 : -1);
const isKing = (p) => p === 2 || p === 4;
const kingRowOf = (seat) => (seat === 0 ? SIZE - 1 : 0);
const fwd = (seat) => (seat === 0 ? 1 : -1);

// Build the initial position. Seat 0 (Black) starts on rows 0-2 and moves
// down; seat 1 (Red) starts on rows 5-7 and moves up. rng is accepted for the
// contract but the start position is deterministic (no hidden information).
export function create(n, rng = Math.random) {
  if (n !== min)
    throw new Error(`checkers needs exactly ${min} players, got ${n}`);
  void rng;
  const board = new Array(PLIES).fill(EMPTY);
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (((r + c) & 1) !== 1) continue; // only dark squares are playable
      if (r < 3) board[sq(r, c)] = MAN[0];
      else if (r >= 5) board[sq(r, c)] = MAN[1];
    }
  }
  return { board, turn: 0, quiet: 0, moveNo: 1, lastMove: null };
}

function pieceDirs(board, i, seat) {
  return isKing(board[i])
    ? ALL_DIRS
    : [
        [fwd(seat), -1],
        [fwd(seat), 1],
      ];
}

// All maximal capture chains starting at `start` for `seat`.
// Each returned path is the list of landing squares (never empty here unless
// the piece has no capture at all). Captured pieces stay on the board during
// enumeration (they block landings) but may not be jumped twice.
function chainsFrom(board, seat, start) {
  const out = [];
  const captured = new Set();
  // The moving piece keeps its type for the whole chain; board[pos] during
  // recursion is the (empty) landing square, so it cannot be inspected.
  const movingKing = isKing(board[start]);
  const dirs = movingKing
    ? ALL_DIRS
    : [
        [fwd(seat), -1],
        [fwd(seat), 1],
      ];
  const walk = (pos, path) => {
    let extended = false;
    const r = rowOf(pos);
    const c = colOf(pos);
    for (const [dr, dc] of dirs) {
      const mr = r + dr;
      const mc = c + dc;
      const lr = r + 2 * dr;
      const lc = c + 2 * dc;
      if (!inBoard(mr, mc) || !inBoard(lr, lc)) continue;
      const mid = sq(mr, mc);
      const land = sq(lr, lc);
      const p = board[mid];
      if (p === EMPTY || seatOf(p) === seat) continue; // need an enemy to jump
      if (captured.has(mid)) continue; // each piece jumped once per move
      if (board[land] !== EMPTY) continue; // landing must be empty
      captured.add(mid);
      path.push(land);
      extended = true;
      if (!movingKing && rowOf(land) === kingRowOf(seat)) {
        out.push(path.slice()); // crowned mid-chain: turn ends here
      } else {
        walk(land, path);
      }
      path.pop();
      captured.delete(mid);
    }
    if (!extended) out.push(path.slice());
  };
  walk(start, []);
  return out;
}

// Legal moves for the player to move. Distinct JSON moves: {from, path}.
export function legal(state) {
  if (!state || !Array.isArray(state.board)) throw new Error("invalid state");
  const seat = state.turn;
  const board = state.board;
  const captures = [];
  for (let i = 0; i < PLIES; i++) {
    if (seatOf(board[i]) !== seat) continue;
    for (const path of chainsFrom(board, seat, i)) {
      if (path.length > 0) captures.push({ from: i, path });
    }
  }
  if (captures.length > 0) return captures; // captures are forced
  const moves = [];
  for (let i = 0; i < PLIES; i++) {
    if (seatOf(board[i]) !== seat) continue;
    for (const [dr, dc] of pieceDirs(board, i, seat)) {
      const r = rowOf(i) + dr;
      const c = colOf(i) + dc;
      if (!inBoard(r, c)) continue;
      const t = sq(r, c);
      if (board[t] === EMPTY) moves.push({ from: i, path: [t] });
    }
  }
  return moves;
}

function sameMove(a, b) {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (a.from !== b.from) return false;
  if (!Array.isArray(a.path) || !Array.isArray(b.path)) return false;
  if (a.path.length === 0 || a.path.length !== b.path.length) return false;
  return a.path.every((v, i) => v === b.path[i]);
}

// Apply a move, returning a NEW state. Throws on illegal/stale moves.
export function apply(state, move) {
  if (!state || !Array.isArray(state.board)) throw new Error("invalid state");
  const moves = legal(state);
  if (!moves.some((m) => sameMove(m, move))) throw new Error("illegal move");
  const seat = state.turn;
  const board = state.board.slice();
  const from = move.from;
  const path = move.path.slice();
  let piece = board[from];
  board[from] = EMPTY;
  let captured = 0;
  // A step is a capture when it spans two squares diagonally over an enemy.
  // (A single-jump capture has path.length === 1, so detect geometrically.)
  let prev = from;
  for (const land of path) {
    const dr = rowOf(land) - rowOf(prev);
    const dc = colOf(land) - colOf(prev);
    if (Math.abs(dr) === 2 && Math.abs(dc) === 2) {
      const mid = sq(rowOf(prev) + dr / 2, colOf(prev) + dc / 2);
      if (board[mid] !== EMPTY && seatOf(board[mid]) !== seat) {
        board[mid] = EMPTY;
        captured++;
      }
    }
    prev = land;
  }
  const to = path[path.length - 1];
  const wasMan = !isKing(piece);
  if (wasMan && rowOf(to) === kingRowOf(seat)) piece = KING[seat];
  board[to] = piece;
  return {
    board,
    turn: 1 - seat,
    // quiet counts plies with no capture and no man advance (draw clock)
    quiet: captured > 0 || wasMan ? 0 : state.quiet + 1,
    moveNo: (state.moveNo || 0) + 1,
    lastMove: { from, path },
  };
}

// Terminal result or null while the game continues.
export function result(state) {
  if (!state || !Array.isArray(state.board)) return null;
  if (state.quiet >= DRAW_PLIES) {
    return {
      winners: [],
      summary: `Draw — ${DRAW_PLIES} moves passed with no capture and no man advance.`,
    };
  }
  let n0 = 0;
  let n1 = 0;
  for (const p of state.board) {
    if (p === MAN[0] || p === KING[0]) n0++;
    else if (p === MAN[1] || p === KING[1]) n1++;
  }
  if (n0 === 0)
    return {
      winners: [1],
      summary: `${NAMES[0]} has no pieces left — ${NAMES[1]} wins.`,
    };
  if (n1 === 0)
    return {
      winners: [0],
      summary: `${NAMES[1]} has no pieces left — ${NAMES[0]} wins.`,
    };
  if (legal(state).length === 0) {
    return {
      winners: [1 - state.turn],
      summary: `${NAMES[state.turn]} has no legal moves — ${NAMES[1 - state.turn]} wins.`,
    };
  }
  return null;
}

// Safe public view for a seat. Checkers has no hidden information.
export function view(state, seat) {
  const s = Number.isInteger(seat) ? seat : 0;
  return {
    board: state.board.slice(),
    turn: state.turn,
    lastMove: state.lastMove
      ? { from: state.lastMove.from, path: state.lastMove.path.slice() }
      : null,
    seat: s,
  };
}

// ---------- bot ----------
const WIN = 100000;
const MAN_VALUE = 100;
const KING_VALUE = 165;

function terminal(r, seat) {
  if (r.winners.length === 0) return 0;
  return r.winners.includes(seat) ? WIN : -WIN;
}

// Simple-move count for a side (space/mobility proxy; ignores forcing rules).
function countMoves(board, seat) {
  let n = 0;
  for (let i = 0; i < PLIES; i++) {
    if (seatOf(board[i]) !== seat) continue;
    for (const [dr, dc] of pieceDirs(board, i, seat)) {
      const r = rowOf(i) + dr;
      const c = colOf(i) + dc;
      if (inBoard(r, c) && board[sq(r, c)] === EMPTY) n++;
    }
  }
  return n;
}

// Material + positional evaluation from `seat`'s perspective.
function evaluate(state, seat) {
  const board = state.board;
  // enemy piece positions for the aggression term
  const theirs = [];
  for (let i = 0; i < PLIES; i++) {
    const s = seatOf(board[i]);
    if (s >= 0 && s !== seat) theirs.push(i);
  }
  let score = 0;
  for (let i = 0; i < PLIES; i++) {
    const p = board[i];
    const s = seatOf(p);
    if (s < 0) continue;
    const r = rowOf(i);
    const c = colOf(i);
    let v;
    if (isKing(p)) {
      v = KING_VALUE;
      // prefer the center for mobility
      v += (6 - Math.abs(3.5 - r) - Math.abs(3.5 - c)) * 0.5;
    } else {
      v = MAN_VALUE;
      const progress = s === 0 ? r : SIZE - 1 - r; // 0..6 toward crowning
      v += progress * 6;
      if (c === 0 || c === SIZE - 1) v += 4; // edge men are harder to trap
    }
    // aggression: close the distance on the nearest enemy (Chebyshev fits
    // diagonal movement). Drives king endgames toward captures instead of
    // shuffling into the quiet-clock draw.
    const foes = s === seat ? theirs : [];
    if (foes.length > 0) {
      let nearest = 99;
      for (const j of foes) {
        const d = Math.max(
          Math.abs(rowOf(j) - r),
          Math.abs(colOf(j) - c)
        );
        if (d < nearest) nearest = d;
      }
      v -= nearest * 1.5;
    }
    score += s === seat ? v : -v;
  }
  // mobility: more open squares for us than for them
  score += (countMoves(board, seat) - countMoves(board, 1 - seat)) * 0.75;
  return score;
}

// Score a move by our best estimate after the opponent's best reply
// (depth-2 minimax over forced legal replies).
function scoreMove(state, move, seat) {
  const next = apply(state, move);
  const r = result(next);
  if (r) return terminal(r, seat);
  let worst = Infinity;
  for (const rm of legal(next)) {
    const after = apply(next, rm);
    const rr = result(after);
    const v = rr ? terminal(rr, seat) : evaluate(after, seat);
    if (v < worst) worst = v;
  }
  if (worst === Infinity) return WIN; // opponent cannot move
  return worst;
}

// One legal move with a meaningful heuristic; deterministic tie-breaking
// given the same rng.
export function bot(state, rng = Math.random) {
  const moves = legal(state);
  if (moves.length === 0) return null; // terminal position
  const seat = state.turn;
  let bestScore = -Infinity;
  let picks = [];
  for (const m of moves) {
    const sc = scoreMove(state, m, seat);
    if (sc > bestScore) {
      bestScore = sc;
      picks = [m];
    } else if (sc === bestScore) {
      picks.push(m);
    }
  }
  if (picks.length === 1) return picks[0];
  const i = Math.floor(rng() * picks.length) % picks.length;
  return picks[i];
}

// ---------- render ----------
const FILES = "abcdefgh";
const squareName = (i) => FILES[colOf(i)] + String(SIZE - rowOf(i));

function pieceLabel(p) {
  if (p === EMPTY) return "empty";
  const seat = seatOf(p);
  return `${NAMES[seat]} ${isKing(p) ? "king" : "man"}`;
}

function moveLabel(m) {
  const pts = [m.from, ...m.path].map(squareName);
  return pts.join(m.path.length > 1 ? " × " : " → ");
}

const CSS = `
.ck-root{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;
  font-family:system-ui,sans-serif;color:#e8edf4;}
.ck-main{display:flex;flex-direction:column;gap:8px;min-width:0;}
.ck-status{margin:0;font-weight:600;min-height:1.4em;}
.ck-board{display:grid;grid-template-columns:repeat(8,1fr);
  width:min(92vw,440px);aspect-ratio:1;border:6px solid #0d1219;
  border-radius:8px;overflow:hidden;touch-action:manipulation;}
.ck-cell{position:relative;display:flex;align-items:center;justify-content:center;
  padding:0;border:0;margin:0;min-width:0;min-height:0;}
.ck-light{background:#9db2c7;}
.ck-dark{background:#41566e;cursor:default;}
.ck-dark.ck-active{cursor:pointer;}
.ck-dark.ck-active:hover{background:#4d6580;}
.ck-cell:focus-visible{outline:3px solid #ffd166;outline-offset:-3px;z-index:2;}
.ck-cell.ck-sel{background:#2e7d5b;}
.ck-cell.ck-dest{background:#3f6f57;}
.ck-cell.ck-dest::after{content:"";position:absolute;inset:22%;
  border:3px dashed #ffd166;border-radius:50%;}
.ck-cell.ck-last::before{content:"";position:absolute;inset:8%;
  border:2px solid rgba(255,209,102,.55);border-radius:6px;}
.ck-piece{width:72%;height:72%;border-radius:50%;display:flex;
  align-items:center;justify-content:center;font-size:clamp(12px,3.4vw,22px);
  line-height:1;box-shadow:inset 0 -3px 4px rgba(0,0,0,.45),0 1px 2px rgba(0,0,0,.5);}
.ck-p0{background:radial-gradient(circle at 35% 30%,#4a5160,#181c24);}
.ck-p1{background:radial-gradient(circle at 35% 30%,#e56a6a,#a32020);}
.ck-king{color:#ffd166;text-shadow:0 1px 2px #000;}
.ck-side{display:flex;flex-direction:column;gap:10px;flex:1 1 220px;min-width:200px;}
.ck-hint{margin:0;font-size:.95rem;opacity:.85;min-height:1.3em;}
.ck-moves{display:flex;flex-wrap:wrap;gap:8px;}
.ck-moves button,.ck-chooser button{min-height:44px;min-width:44px;
  padding:6px 12px;border-radius:8px;border:1px solid #5a7089;
  background:#22303f;color:#e8edf4;font:inherit;cursor:pointer;}
.ck-moves button:hover,.ck-chooser button:hover{background:#2e4156;}
.ck-moves button:focus-visible,.ck-chooser button:focus-visible{
  outline:3px solid #ffd166;outline-offset:2px;}
.ck-chooser{display:flex;flex-direction:column;gap:8px;
  border:1px solid #5a7089;border-radius:8px;padding:10px;}
.ck-chooser-title{margin:0;font-size:.9rem;opacity:.9;}
.ck-legend{margin:0;font-size:.85rem;opacity:.7;}
`;

function ensureStyles(doc) {
  if (typeof doc.getElementById === "function" && doc.getElementById("ck-styles"))
    return;
  if (typeof doc.createElement !== "function" || !doc.head) return;
  const style = doc.createElement("style");
  style.id = "ck-styles";
  style.textContent = CSS;
  doc.head.appendChild(style);
}

// Render playable DOM into root. moves is the legal move list for the local
// seat (empty for spectators/inactive seats); send(move) submits a move.
export function render(root, view, moves, send) {
  if (!root) throw new Error("render: root element required");
  const doc =
    root.ownerDocument ||
    (typeof document !== "undefined" ? document : null);
  if (!doc || typeof doc.createElement !== "function")
    throw new Error("render: DOM required");
  if (typeof send !== "function") throw new Error("render: send must be a function");
  ensureStyles(doc);

  const board = Array.isArray(view.board) ? view.board : new Array(PLIES).fill(EMPTY);
  const turn = view.turn === 1 ? 1 : 0;
  const list = Array.isArray(moves) ? moves : [];
  const interactive = list.length > 0;
  const forced = interactive && list[0].path.length > 1;

  root.textContent = "";
  let selected = null; // selected origin square index

  const wrap = doc.createElement("div");
  wrap.className = "ck-root";

  const main = doc.createElement("div");
  main.className = "ck-main";
  wrap.appendChild(main);

  const status = doc.createElement("p");
  status.className = "ck-status";
  status.setAttribute("role", "status");
  main.appendChild(status);

  const grid = doc.createElement("div");
  grid.className = "ck-board";
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", "Checkers board");
  main.appendChild(grid);

  const legend = doc.createElement("p");
  legend.className = "ck-legend";
  legend.textContent = `${NAMES[0]} moves first and captures are compulsory. Tap a piece, then a highlighted square.`;
  main.appendChild(legend);

  const side = doc.createElement("div");
  side.className = "ck-side";
  wrap.appendChild(side);

  const hint = doc.createElement("p");
  hint.className = "ck-hint";
  hint.setAttribute("aria-live", "polite");
  side.appendChild(hint);

  const movesBox = doc.createElement("div");
  movesBox.className = "ck-moves";
  movesBox.setAttribute("aria-label", "Available moves");
  side.appendChild(movesBox);

  const chooser = doc.createElement("div");
  chooser.className = "ck-chooser";
  chooser.hidden = true;
  chooser.setAttribute("aria-label", "Choose a capture path");
  side.appendChild(chooser);

  const origins = new Set(list.map((m) => m.from));
  const cellEls = new Map();

  function destsFor(from) {
    const map = new Map(); // first landing -> moves
    for (const m of list) {
      if (m.from !== from) continue;
      const key = m.path[0];
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(m);
    }
    return map;
  }

  function refresh() {
    const dests = selected === null ? new Map() : destsFor(selected);
    for (let i = 0; i < PLIES; i++) {
      const el = cellEls.get(i);
      if (!el) continue;
      const isOrigin = interactive && origins.has(i);
      el.className = el.className.replace(/ ?ck-(active|sel|dest)/g, "");
      if (isOrigin) el.className += " ck-active";
      if (i === selected) el.className += " ck-sel";
      else if (dests.has(i)) el.className += " ck-dest";
      const p = board[i];
      let label = `${squareName(i)}: ${pieceLabel(p)}`;
      if (i === selected) label += ", selected";
      else if (dests.has(i)) label += ", move target";
      el.setAttribute("aria-label", label);
    }
    status.textContent = interactive
      ? `${NAMES[turn]} to move${forced ? " — captures are forced" : ""}.`
      : `Spectating — ${NAMES[turn]} to move.`;
    hint.textContent = !interactive
      ? "Waiting for the active players."
      : selected === null
        ? forced
          ? "Pick a piece to capture."
          : "Pick one of your pieces."
        : dests.size > 1 && [...dests.values()].some((v) => v.length > 1)
          ? "Choose a destination; shared capture steps will ask for a path."
          : "Choose a highlighted destination, or tap the piece again to cancel.";
    // full legal move list (accessible fallback + quick play)
    movesBox.textContent = "";
    for (const m of list) {
      const b = doc.createElement("button");
      b.type = "button";
      b.textContent = moveLabel(m);
      b.setAttribute("aria-label", `Move ${moveLabel(m)}`);
      b.addEventListener("click", () => {
        selected = null;
        chooser.hidden = true;
        send(m);
        refresh();
      });
      movesBox.appendChild(b);
    }
  }

  function showChooser(opts) {
    chooser.textContent = "";
    const title = doc.createElement("p");
    title.className = "ck-chooser-title";
    title.textContent = "Several captures share this step — pick a path:";
    chooser.appendChild(title);
    for (const m of opts) {
      const b = doc.createElement("button");
      b.type = "button";
      b.textContent = moveLabel(m);
      b.setAttribute("aria-label", `Capture path ${moveLabel(m)}`);
      b.addEventListener("click", () => {
        selected = null;
        chooser.hidden = true;
        send(m);
        refresh();
      });
      chooser.appendChild(b);
    }
    chooser.hidden = false;
  }

  function onCell(i) {
    if (!interactive) return;
    if (selected === null) {
      if (origins.has(i)) selected = i;
      refresh();
      return;
    }
    if (i === selected) {
      selected = null;
      chooser.hidden = true;
      refresh();
      return;
    }
    const opts = list.filter((m) => m.from === selected && m.path[0] === i);
    if (opts.length === 1) {
      const mv = opts[0];
      selected = null;
      chooser.hidden = true;
      send(mv);
      refresh();
      return;
    }
    if (opts.length > 1) {
      showChooser(opts);
      return;
    }
    selected = origins.has(i) ? i : null;
    chooser.hidden = true;
    refresh();
  }

  for (let i = 0; i < PLIES; i++) {
    const r = rowOf(i);
    const c = colOf(i);
    const dark = ((r + c) & 1) === 1;
    let el;
    if (dark) {
      el = doc.createElement("button");
      el.type = "button";
      el.addEventListener("click", () => onCell(i));
    } else {
      el = doc.createElement("div");
      el.setAttribute("aria-hidden", "true");
    }
    el.className = dark ? "ck-cell ck-dark" : "ck-cell ck-light";
    el.setAttribute("data-i", String(i));
    const p = board[i];
    if (p !== EMPTY) {
      const piece = doc.createElement("span");
      piece.className =
        "ck-piece " + (seatOf(p) === 0 ? "ck-p0" : "ck-p1") +
        (isKing(p) ? " ck-king" : "");
      if (isKing(p)) piece.textContent = "♛";
      el.appendChild(piece);
    }
    if (view.lastMove && (view.lastMove.from === i || view.lastMove.path.includes(i))) {
      el.className += " ck-last";
    }
    cellEls.set(i, el);
    grid.appendChild(el);
  }

  refresh();
  root.appendChild(wrap);
}
