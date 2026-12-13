// Ludo — a 2–4 player race home for Table Sixteen.
//
// Variant (original wording, original board art):
// - Each player owns four pawns. All start in the yard (off the track).
// - On your turn you roll a six-sided die (the server rolls it — you never
//   choose the value). You need an exact 6 to bring one pawn out of the yard
//   onto your start square.
// - A pawn on the board travels 51 shared squares (its start square counts
//   as the first), then turns into its private 5-square home path, then home.
// - Exact entry: a pawn must land EXACTLY on the final home square. A roll
//   that would overshoot simply cannot be used by that pawn.
// - Capture: landing on a shared square occupied by one or more opponent
//   pawns sends every opponent pawn there back to the yard. Start squares and
//   the star squares eight steps ahead of each start are SAFE: no captures
//   happen there.
// - Stacking: your own pawns may share a square freely (no blocking).
// - Bonus rolls: rolling a 6, or making any capture, earns another roll.
//   Three 6s in a row forfeits the turn (the third roll is wasted).
// - If your roll cannot move any pawn, your turn passes automatically.
// - First player to bring all four pawns home wins.
//
// Pawn position encoding (one number per pawn):
//   -1        yard
//   0..50     shared track, relative to the player's start square;
//             absolute square = (seat * 13 + rel) % 52
//   51..55    private home path (rel 51 is the square just inside the path)
//   56        home (finished)
//
// Move representation (JSON objects, distinct):
//   { act: 'roll' }            roll the die (phase 'roll' only)
//   { act: 'move', pawn: 0..3} move that pawn with the current dice (phase 'move')
//
// Dice randomness lives in the state (state.rngSeed, a 32-bit seed advanced
// deterministically on every roll). The server seeds it from its rng in
// create(), so rolls are server-side, reproducible for tests, and never
// client-controlled. The seed is not exposed in views.

export const id = 'ludo';
export const name = 'Ludo';
export const min = 2;
export const max = 4;

export const rules =
  'Ludo race: each player has four pawns starting in the yard. ' +
  'Roll the die (the server rolls it for you). You need an exact 6 to ' +
  'bring a pawn out onto your start square. Pawns then travel 51 shared ' +
  'squares, turn into your private 5-square home path, and must land ' +
  'exactly on home — overshooting is not allowed. ' +
  'Landing on opponent pawns sends them back to the yard, except on safe ' +
  'squares (start squares and star squares). Your own pawns may stack. ' +
  'A 6 or a capture earns a bonus roll; three 6s in a row forfeits the ' +
  'turn. A roll that cannot move anything passes the turn. ' +
  'First player to get all four pawns home wins.';

// --- geometry / constants ---------------------------------------------------

export const TRACK_LEN = 52; // shared squares
export const HOME_PATH_LEN = 5; // private squares per player
export const HOME = 56; // finished position (51 shared + 5 path + 1)
export const YARD = -1;

// Clockwise 52-square loop on a 15x15 grid, [row, col], seat 0 starting at
// index 0. Purely presentational: game logic only uses the square index.
export const TRACK_CELLS = Object.freeze([
  [6, 1], [6, 2], [6, 3], [6, 4], [6, 5],
  [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6], [0, 7], [0, 8],
  [1, 8], [2, 8], [3, 8], [4, 8], [5, 8],
  [6, 9], [6, 10], [6, 11], [6, 12], [6, 13], [6, 14],
  [7, 14],
  [8, 14],
  [8, 13], [8, 12], [8, 11], [8, 10], [8, 9],
  [9, 8], [10, 8], [11, 8], [12, 8], [13, 8], [14, 8],
  [14, 7], [14, 6],
  [13, 6], [12, 6], [11, 6], [10, 6], [9, 6],
  [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  [7, 0], [6, 0],
]);

// Home path cells per seat, rel 51..55 in order.
export const HOME_CELLS = Object.freeze([
  Object.freeze([[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]]),
  Object.freeze([[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]]),
  Object.freeze([[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]]),
  Object.freeze([[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]]),
]);

// Top-left [row, col] of each 6x6 yard. Seat 0 bottom-left, 1 top-right,
// 2 bottom-right, 3 top-left (clockwise).
export const YARD_ORIGINS = Object.freeze([
  Object.freeze([9, 0]),
  Object.freeze([0, 9]),
  Object.freeze([9, 9]),
  Object.freeze([0, 0]),
]);

export const SEAT_COLORS = Object.freeze(['#e5484d', '#ffb224', '#4f9cf9', '#46c46a']);

/** Absolute (0..51) square of a pawn, or null when off the shared track. */
export function absSquare(seat, rel) {
  if (!Number.isInteger(rel) || rel < 0 || rel > 50) return null;
  return (seat * 13 + rel) % TRACK_LEN;
}

/** Set of safe absolute squares: each start square and each star square. */
export function safeSquares() {
  const set = new Set();
  for (let s = 0; s < 4; s += 1) {
    set.add((s * 13) % TRACK_LEN);
    set.add((s * 13 + 8) % TRACK_LEN);
  }
  return set;
}
const SAFE = safeSquares();

// --- deterministic dice PRNG (lives inside the state) ------------------------

/**
 * One mulberry32-style step. Returns { dice (1..6), seed (next seed) }.
 * Exported for tests; apply() uses it internally so dice are server-side,
 * deterministic given the state, and never chosen by a client.
 */
export function rollFor(seed) {
  let a = (seed + 0x6d2b79f5) | 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { dice: 1 + Math.floor(u * 6), seed: a >>> 0 };
}

// --- state --------------------------------------------------------------------

function freshPawns() {
  return Array.from({ length: 4 }, () => YARD);
}

export function create(n = min, rng = Math.random) {
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`ludo needs ${min}-${max} players`);
  }
  const seed = (Math.floor(rng() * 4294967296) >>> 0);
  return {
    players: n,
    turn: 0,
    phase: 'roll', // 'roll' | 'move'
    dice: null, // current roll while phase === 'move'
    rngSeed: seed,
    sixStreak: 0, // consecutive 6s rolled during the current turn
    pawns: Array.from({ length: n }, freshPawns),
    over: false,
    winner: null,
    last: null,
  };
}

function nextSeat(state, from) {
  return (from + 1) % state.players;
}

/** Can pawn at rel move by dice? (exact home entry enforced) */
function canMove(rel, dice) {
  if (rel === HOME) return false;
  if (rel === YARD) return dice === 6;
  return rel + dice <= HOME;
}

function movablePawns(state) {
  const out = [];
  const pawns = state.pawns[state.turn];
  for (let i = 0; i < pawns.length; i += 1) {
    if (canMove(pawns[i], state.dice)) out.push(i);
  }
  return out;
}

function isRollMove(move) {
  return !!move && typeof move === 'object' && move.act === 'roll';
}

function isMoveMove(move) {
  return !!move && typeof move === 'object' && move.act === 'move' &&
    Number.isInteger(move.pawn) && move.pawn >= 0 && move.pawn < 4;
}

export function legal(state) {
  if (!state || state.over) return [];
  if (state.phase === 'roll') return [{ act: 'roll' }];
  return movablePawns(state).map((pawn) => ({ act: 'move', pawn }));
}

function endTurn(state, seat, last) {
  return {
    ...state,
    turn: nextSeat(state, seat),
    phase: 'roll',
    dice: null,
    sixStreak: 0,
    last,
  };
}

export function apply(state, move) {
  if (!state) throw new Error('missing state');
  if (state.over) throw new Error('game is already finished');
  if (!isRollMove(move) && !isMoveMove(move)) {
    throw new Error('move must be {act:"roll"} or {act:"move",pawn:n}');
  }

  if (isRollMove(move)) {
    if (state.phase !== 'roll') {
      throw new Error('choose a pawn for the current roll first');
    }
    const seat = state.turn;
    const { dice, seed } = rollFor(state.rngSeed);
    const streak = dice === 6 ? state.sixStreak + 1 : 0;

    // Three 6s in a row: the third roll is forfeit.
    if (dice === 6 && streak >= 3) {
      return endTurn({ ...state, rngSeed: seed, sixStreak: streak }, seat, {
        type: 'forfeit', seat, dice, reason: 'three sixes',
      });
    }

    const probe = { ...state, rngSeed: seed, dice, phase: 'move' };
    if (movablePawns(probe).length === 0) {
      return endTurn({ ...state, rngSeed: seed, dice, sixStreak: streak }, seat, {
        type: 'pass', seat, dice,
      });
    }
    return {
      ...state,
      rngSeed: seed,
      phase: 'move',
      dice,
      sixStreak: streak,
      last: { type: 'roll', seat, dice },
    };
  }

  // act === 'move'
  if (state.phase !== 'move' || state.dice === null) {
    throw new Error('roll the die before moving');
  }
  const seat = state.turn;
  const dice = state.dice;
  const pawn = move.pawn;
  const pawns = state.pawns[seat];
  const from = pawns[pawn];
  if (!canMove(from, dice)) {
    throw new Error('that pawn cannot move with this roll');
  }

  const to = from === YARD ? 0 : from + dice;
  const nextPawns = state.pawns.map((row, s) =>
    s === seat ? row.slice() : row.slice());
  const mine = nextPawns[seat];
  mine[pawn] = to;

  // Captures: shared square, not safe, opponents there go back to the yard.
  const captured = [];
  const destAbs = absSquare(seat, to);
  if (destAbs !== null && !SAFE.has(destAbs)) {
    for (let s = 0; s < state.players; s += 1) {
      if (s === seat) continue;
      const row = nextPawns[s];
      for (let i = 0; i < row.length; i += 1) {
        if (absSquare(s, row[i]) === destAbs) {
          captured.push({ seat: s, pawn: i, from: row[i] });
          row[i] = YARD;
        }
      }
    }
  }

  const won = mine.every((rel) => rel === HOME);
  const bonus = (dice === 6 || captured.length > 0) && !won;
  const last = { type: 'move', seat, pawn, from, to, dice, captured, won };

  if (won) {
    return {
      ...state,
      pawns: nextPawns,
      over: true,
      winner: seat,
      dice: null,
      last,
    };
  }

  if (bonus) {
    return {
      ...state,
      pawns: nextPawns,
      phase: 'roll',
      dice: null,
      // sixStreak already counted at roll time; a capture on a non-6 keeps
      // the streak at 0 (dice !== 6 reset it during the roll).
      last,
    };
  }
  return endTurn({ ...state, pawns: nextPawns, sixStreak: 0 }, seat, last);
}

// --- result --------------------------------------------------------------------

export function result(state) {
  if (!state) return null;
  for (let s = 0; s < state.pawns.length; s += 1) {
    if (state.pawns[s].every((rel) => rel === HOME)) {
      return {
        winners: [s],
        summary: `Player ${s + 1} brought all four pawns home and wins.`,
      };
    }
  }
  if (state.over) {
    // Defensive: marked finished but nobody home (should not happen).
    return { winners: [], summary: 'Draw.' };
  }
  return null;
}

// --- view -----------------------------------------------------------------------

export function view(state, seat = 0) {
  const s = Number.isInteger(seat) && seat >= 0 && seat < state.players ? seat : 0;
  return {
    seat: s,
    players: state.players,
    turn: state.turn,
    phase: state.phase,
    dice: state.dice,
    yourTurn: !state.over && state.turn === s,
    over: !!state.over,
    winner: state.winner,
    // Ludo is open information: every pawn position is public.
    pawns: state.pawns.map((row) => row.slice()),
    last: state.last ? JSON.parse(JSON.stringify(state.last)) : null,
  };
}

// --- bot ------------------------------------------------------------------------

function threatAt(state, seat, rel) {
  // How many opponent pawns sit 1..6 squares behind this shared square and
  // could capture it on their next roll? Only relevant off safe squares.
  const destAbs = absSquare(seat, rel);
  if (destAbs === null || SAFE.has(destAbs)) return 0;
  let threat = 0;
  for (let s = 0; s < state.players; s += 1) {
    if (s === seat) continue;
    for (const oRel of state.pawns[s]) {
      const oAbs = absSquare(s, oRel);
      if (oAbs === null) continue;
      const gap = (destAbs - oAbs + TRACK_LEN) % TRACK_LEN;
      if (gap >= 1 && gap <= 6) threat += 1;
    }
  }
  return threat;
}

function scoreMove(state, move) {
  const seat = state.turn;
  const next = apply(state, move);
  const last = next.last;

  if (next.over) return 100000; // winning move

  let score = 0;
  for (const cap of last.captured) score += 130 + cap.from;
  if (last.to === HOME) score += 220;
  else if (last.to > 50) score += 90 + last.to; // onto/along the safe home path
  else if (last.from === YARD) score += 70; // entering play
  else score += last.to * 0.5; // general progress, favours advanced pawns

  score -= threatAt(state, seat, last.to) * 45;
  return score;
}

export function bot(state, rng = Math.random) {
  const moves = legal(state);
  if (moves.length === 0) throw new Error('ludo bot called with no legal moves');
  if (moves.length === 1) return moves[0];
  const scored = moves.map((m) => ({ m, score: scoreMove(state, m) }));
  let top = -Infinity;
  for (const c of scored) if (c.score > top) top = c.score;
  const tied = scored.filter((c) => c.score === top);
  const pick = Math.min(tied.length - 1, Math.max(0, Math.floor(rng() * tied.length)));
  return tied[pick].m;
}

// --- rendering --------------------------------------------------------------------
// Browser DOM only, never at import time. Styles are namespaced .lud- and
// injected once. The board is an original 15x15 cross layout drawn with CSS;
// no commercial board art or branding is reproduced.

const STYLE_ID = 'ludo-style';

const CSS = `
.lud-wrap { font-family: system-ui, sans-serif; color: #ece6d8; max-width: 640px; margin: 0 auto; }
.lud-status { margin: 8px 0; font-size: 1rem; min-height: 2.6em; line-height: 1.3; }
.lud-event { opacity: 0.85; font-size: 0.9rem; display: block; }
.lud-dice-row { display: flex; align-items: center; gap: 10px; margin: 6px 0; flex-wrap: wrap; }
.lud-die {
  width: 46px; height: 46px; border-radius: 10px; background: #f4efe2; color: #1c1f26;
  display: flex; align-items: center; justify-content: center;
  font-size: 1.5rem; font-weight: 800; border: 2px solid #10131a; flex: none;
}
.lud-btn {
  appearance: none; border: 2px solid #10131a; border-radius: 10px; cursor: pointer;
  background: #ffd166; color: #1c1f26; font-weight: 700; font-size: 1rem;
  min-height: 44px; padding: 8px 18px;
}
.lud-btn:hover, .lud-btn:focus-visible { background: #ffdf8f; outline: 3px solid #ffd166; }
.lud-btn:disabled { opacity: 0.5; cursor: default; }
.lud-board {
  display: grid; grid-template-columns: repeat(15, 1fr); grid-template-rows: repeat(15, 1fr);
  aspect-ratio: 1 / 1; width: min(100%, 540px); margin: 0 auto;
  background: #20242e; border: 3px solid #10131a; border-radius: 12px; overflow: hidden;
}
.lud-cell {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4%;
  background: #3a4152; border: 1px solid #262b36; box-sizing: border-box;
  font-size: clamp(7px, 1.6vw, 12px); color: #cfd6e4; line-height: 1;
}
.lud-cell.lud-target { box-shadow: inset 0 0 0 3px #ffd166; }
.lud-cell.lud-safe::after { content: '\\2605'; position: absolute; opacity: 0.9; }
.lud-cell { position: relative; }
.lud-yard { position: relative; box-sizing: border-box; padding: 6%; }
.lud-yard-inner {
  position: absolute; inset: 16%; border-radius: 14%;
  background: #262b36; border: 2px solid #10131a;
  display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; gap: 10%; padding: 12%;
}
.lud-slot {
  border-radius: 50%; border: 2px dashed rgba(236, 230, 216, 0.4); box-sizing: border-box;
  display: flex; align-items: center; justify-content: center; padding: 0; background: transparent;
}
.lud-center {
  grid-row: 7 / span 3; grid-column: 7 / span 3; box-sizing: border-box;
  background: conic-gradient(from 45deg, #e5484d 0 25%, #ffb224 25% 50%, #4f9cf9 50% 75%, #46c46a 75% 100%);
  display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 6%;
  border: 2px solid #10131a;
}
.lud-pawn {
  width: 44%; aspect-ratio: 1 / 1; border-radius: 50%; box-sizing: border-box;
  border: 2px solid #10131a; flex: none; padding: 0; display: block;
}
.lud-pawn-slot { width: 82%; aspect-ratio: 1 / 1; }
.lud-pawn.lud-playable, .lud-slot.lud-playable {
  cursor: pointer; box-shadow: 0 0 0 3px #fff, 0 0 10px 3px rgba(255, 255, 255, 0.65);
}
.lud-pawn.lud-playable:hover, .lud-pawn.lud-playable:focus-visible,
.lud-slot.lud-playable:hover, .lud-slot.lud-playable:focus-visible { outline: 3px solid #ffd166; }
.lud-c0 { background-color: #e5484d; }
.lud-c1 { background-color: #ffb224; }
.lud-c2 { background-color: #4f9cf9; }
.lud-c3 { background-color: #46c46a; }
.lud-yard.lud-c0 .lud-yard-inner { background: #4a2226; }
.lud-yard.lud-c1 .lud-yard-inner { background: #4a3a17; }
.lud-yard.lud-c2 .lud-yard-inner { background: #1e3350; }
.lud-yard.lud-c3 .lud-yard-inner { background: #1e4029; }
.lud-legend { display: flex; flex-wrap: wrap; gap: 10px; margin: 10px 0; font-size: 0.9rem; }
.lud-legend-item { display: flex; align-items: center; gap: 6px; }
.lud-chip { width: 14px; height: 14px; border-radius: 50%; border: 2px solid #10131a; flex: none; }
.lud-moves { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
.lud-rules { margin-top: 10px; font-size: 0.85rem; }
.lud-rules summary { cursor: pointer; }
@media (max-width: 480px) {
  .lud-status { font-size: 0.9rem; }
  .lud-die { width: 38px; height: 38px; font-size: 1.2rem; }
  .lud-btn { font-size: 0.9rem; padding: 6px 12px; }
}
`;

function ensureStyle(doc) {
  if (doc.getElementById && doc.getElementById(STYLE_ID)) return;
  const el = doc.createElement('style');
  el.id = STYLE_ID;
  el.textContent = CSS;
  const host = doc.head || doc.body || doc.documentElement;
  if (host && typeof host.appendChild === 'function') host.appendChild(el);
}

function clear(root) {
  if (typeof root.replaceChildren === 'function') root.replaceChildren();
  else while (root.firstChild) root.removeChild(root.firstChild);
}

function place(el, row, col, span = 1) {
  el.style.gridRow = span > 1 ? `${row + 1} / span ${span}` : String(row + 1);
  el.style.gridColumn = span > 1 ? `${col + 1} / span ${span}` : String(col + 1);
}

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function describeLast(viewState, seat) {
  const last = viewState.last;
  if (!last) return '';
  const who = (s) => (s === seat ? 'You' : `Player ${s + 1}`);
  switch (last.type) {
    case 'roll': return `${who(last.seat)} rolled a ${last.dice}.`;
    case 'move': {
      const cap = last.captured && last.captured.length
        ? ` ${who(last.seat)} captured ${last.captured.map((c) => `Player ${c.seat + 1}`).join(' and ')}!`
        : '';
      const win = last.won ? ` ${who(last.seat)} is home!` : '';
      return `${who(last.seat)} moved pawn ${last.pawn + 1} to square ${last.to > 50 ? 'home path' : last.to}.${cap}${win}`;
    }
    case 'pass': return `${who(last.seat)} rolled ${last.dice} and cannot move — turn passes.`;
    case 'forfeit': return `${who(last.seat)} rolled a third 6 in a row — turn forfeited.`;
    default: return '';
  }
}

function guidance(viewState, seat) {
  if (viewState.over) {
    return viewState.winner === null
      ? 'Game over — draw.'
      : `Game over — ${viewState.winner === seat ? 'you win' : `Player ${viewState.winner + 1} wins`}!`;
  }
  if (viewState.yourTurn) {
    return viewState.phase === 'roll'
      ? 'Your turn — roll the die.'
      : `You rolled a ${viewState.dice}. Choose a pawn to move.`;
  }
  return `Waiting for Player ${viewState.turn + 1}…`;
}

export function render(root, viewState, moves, send) {
  if (!root || typeof root.appendChild !== 'function') {
    throw new TypeError('render needs a root element');
  }
  const doc = (root.ownerDocument) || globalThis.document;
  if (!doc || typeof doc.createElement !== 'function') {
    throw new Error('render needs a DOM document');
  }
  ensureStyle(doc);
  clear(root);

  const seat = Number.isInteger(viewState.seat) ? viewState.seat : 0;
  const moveList = Array.isArray(moves) ? moves : [];
  const canRoll = viewState.yourTurn && viewState.phase === 'roll' &&
    moveList.some((m) => isRollMove(m));
  const moveMoves = viewState.yourTurn && viewState.phase === 'move'
    ? moveList.filter((m) => isMoveMove(m))
    : [];
  const movablePawns = new Set(moveMoves.map((m) => m.pawn));

  const wrap = el(doc, 'div', 'lud-wrap');

  // Status + last event.
  const status = el(doc, 'p', 'lud-status');
  if (status.setAttribute) status.setAttribute('role', 'status');
  status.appendChild(doc.createTextNode(guidance(viewState, seat)));
  const eventText = describeLast(viewState, seat);
  if (eventText) status.appendChild(el(doc, 'span', 'lud-event', eventText));
  wrap.appendChild(status);

  // Dice + roll button.
  const diceRow = el(doc, 'div', 'lud-dice-row');
  const dieFace = viewState.dice !== null && viewState.dice !== undefined
    ? viewState.dice
    : (viewState.last && Number.isInteger(viewState.last.dice) ? viewState.last.dice : null);
  diceRow.appendChild(el(doc, 'div', 'lud-die', dieFace === null ? '–' : String(dieFace)));
  if (canRoll) {
    const rollBtn = el(doc, 'button', 'lud-btn', 'Roll the die');
    rollBtn.type = 'button';
    if (rollBtn.setAttribute) rollBtn.setAttribute('aria-label', 'Roll the die');
    rollBtn.addEventListener('click', () => {
      if (typeof send === 'function') send({ act: 'roll' });
    });
    diceRow.appendChild(rollBtn);
  }
  wrap.appendChild(diceRow);

  // Board.
  const board = el(doc, 'div', 'lud-board');
  if (board.setAttribute) board.setAttribute('aria-label', 'Ludo board');

  // Square element lookup for pawn placement and target highlights.
  const squareEls = new Map(); // abs square index -> element
  const homeCellEls = new Map(); // `${seat}:${rel}` -> element
  const yardSlots = []; // seat -> [slotEl x4]

  // Yards.
  for (let s = 0; s < viewState.players; s += 1) {
    const [r0, c0] = YARD_ORIGINS[s];
    const yard = el(doc, 'div', `lud-yard lud-c${s}`);
    place(yard, r0, c0, 6);
    const inner = el(doc, 'div', 'lud-yard-inner');
    const slots = [];
    for (let i = 0; i < 4; i += 1) {
      const slot = el(doc, 'button', 'lud-slot');
      slot.type = 'button';
      slots.push(slot);
      inner.appendChild(slot);
    }
    yard.appendChild(inner);
    board.appendChild(yard);
    yardSlots.push(slots);
  }

  // Track squares.
  TRACK_CELLS.forEach((cell, idx) => {
    const div = el(doc, 'div', 'lud-cell');
    place(div, cell[0], cell[1]);
    for (let s = 0; s < viewState.players; s += 1) {
      if ((s * 13) % TRACK_LEN === idx) div.classList.add(`lud-c${s}`);
      if ((s * 13 + 8) % TRACK_LEN === idx) div.classList.add('lud-safe');
    }
    board.appendChild(div);
    squareEls.set(idx, div);
  });

  // Home paths.
  for (let s = 0; s < viewState.players; s += 1) {
    HOME_CELLS[s].forEach((cell, j) => {
      const div = el(doc, 'div', `lud-cell lud-c${s}`);
      place(div, cell[0], cell[1]);
      board.appendChild(div);
      homeCellEls.set(`${s}:${51 + j}`, div);
    });
  }

  // Center (finished pawns gather here).
  const center = el(doc, 'div', 'lud-center');
  board.appendChild(center);
  wrap.appendChild(board);

  // Destination highlights for the current player's legal moves.
  const pawnsNow = viewState.pawns;
  for (const m of moveMoves) {
    const from = pawnsNow[seat][m.pawn];
    const to = from === YARD ? 0 : from + viewState.dice;
    const targetEl = to > 50 ? homeCellEls.get(`${seat}:${to}`) : squareEls.get(absSquare(seat, to));
    if (targetEl) targetEl.classList.add('lud-target');
  }

  // Pawn placement.
  function makePawn(s, pawnIdx, slotStyle, forceSpan) {
    const movable = !forceSpan && s === seat && movablePawns.has(pawnIdx);
    const node = el(doc, movable ? 'button' : 'span',
      `lud-pawn lud-c${s}${slotStyle ? ' lud-pawn-slot' : ''}${movable ? ' lud-playable' : ''}`);
    if (movable) node.type = 'button';
    const label = `Player ${s + 1} pawn ${pawnIdx + 1}${movable ? ' (can move)' : ''}`;
    if (node.setAttribute) node.setAttribute('aria-label', label);
    if (movable) {
      node.addEventListener('click', () => {
        if (typeof send === 'function') send({ act: 'move', pawn: pawnIdx });
      });
    }
    return node;
  }

  for (let s = 0; s < viewState.players; s += 1) {
    const row = pawnsNow[s];
    for (let i = 0; i < row.length; i += 1) {
      const rel = row[i];
      if (rel === YARD) {
        const slot = yardSlots[s][i];
        const movable = s === seat && movablePawns.has(i);
        if (movable) {
          slot.classList.add('lud-playable');
          if (slot.setAttribute) {
            slot.setAttribute('aria-label', `Player ${s + 1} pawn ${i + 1} (can enter the board)`);
          }
          slot.addEventListener('click', () => {
            if (typeof send === 'function') send({ act: 'move', pawn: i });
          });
        }
        slot.appendChild(makePawn(s, i, true, true));
      } else if (rel === HOME) {
        center.appendChild(makePawn(s, i, false));
      } else if (rel > 50) {
        const cell = homeCellEls.get(`${s}:${rel}`);
        if (cell) cell.appendChild(makePawn(s, i, false));
      } else {
        const cell = squareEls.get(absSquare(s, rel));
        if (cell) cell.appendChild(makePawn(s, i, false));
      }
    }
  }

  // Yard slots are only interactive when they hold a movable pawn.
  for (let s = 0; s < viewState.players; s += 1) {
    for (let i = 0; i < 4; i += 1) {
      const slot = yardSlots[s][i];
      if (slot.classList.contains('lud-playable')) continue;
      slot.disabled = true;
      const hasPawn = pawnsNow[s][i] === YARD;
      if (slot.setAttribute) {
        slot.setAttribute('aria-label', hasPawn
          ? `Player ${s + 1} pawn ${i + 1} (in yard)`
          : `Player ${s + 1} yard (empty)`);
      }
    }
  }

  // Explicit move buttons (mobile-friendly, mirrors board clicks).
  if (moveMoves.length > 0) {
    const bar = el(doc, 'div', 'lud-moves');
    for (const m of moveMoves) {
      const from = pawnsNow[seat][m.pawn];
      const to = from === YARD ? 0 : from + viewState.dice;
      const where = to === HOME ? 'home' : to > 50 ? `home path ${to - 50}` :
        from === YARD ? 'onto the board' : `square ${to}`;
      const btn = el(doc, 'button', 'lud-btn', `Pawn ${m.pawn + 1} → ${where}`);
      btn.type = 'button';
      if (btn.setAttribute) {
        btn.setAttribute('aria-label', `Move pawn ${m.pawn + 1} to ${where}`);
      }
      btn.addEventListener('click', () => {
        if (typeof send === 'function') send({ act: 'move', pawn: m.pawn });
      });
      bar.appendChild(btn);
    }
    wrap.appendChild(bar);
  }

  // Legend.
  const legend = el(doc, 'div', 'lud-legend');
  for (let s = 0; s < viewState.players; s += 1) {
    const item = el(doc, 'span', 'lud-legend-item');
    const chip = el(doc, 'span', `lud-chip lud-c${s}`);
    if (chip.setAttribute) chip.setAttribute('aria-hidden', 'true');
    const homeCount = pawnsNow[s].filter((rel) => rel === HOME).length;
    const you = s === seat ? ' (you)' : '';
    item.appendChild(chip);
    item.appendChild(doc.createTextNode(`Player ${s + 1}${you} — ${homeCount}/4 home`));
    legend.appendChild(item);
  }
  wrap.appendChild(legend);

  // Rules.
  const rulesEl = el(doc, 'details', 'lud-rules');
  rulesEl.appendChild(el(doc, 'summary', '', 'Rules'));
  rulesEl.appendChild(el(doc, 'p', '', rules));
  wrap.appendChild(rulesEl);

  root.appendChild(wrap);
}
