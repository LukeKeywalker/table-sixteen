// Go — a compact implementation of the classic territory game on a 9x9 board.
//
// Rules (inline summary, also shown in the UI):
// - Two players share a 9x9 board of intersections. Seat 0 plays Black and
//   moves first; seat 1 plays White.
// - On a turn a player places one stone on any empty intersection, or passes.
// - Captures: any enemy group (orthogonally connected stones) with no empty
//   adjacent intersections ("liberties") is removed from the board at once.
// - Suicide is forbidden: a move may not create a group of one's own stones
//   with zero liberties, unless it captures enemy stones first.
// - Ko / superko: a move may not recreate any earlier board position of this
//   game (positional superko). This automatically forbids immediate ko
//   recaptures and every longer repetition cycle.
// - The game ends when both players pass in a row.
// - Scoring is Chinese area scoring: each stone on the board plus every empty
//   region bordered by exactly one colour counts for that colour. Regions
//   touching both colours (dame) count for nobody. White receives 5.5 komi.
// - Dead stones: this module does not arbitrate dead-or-alive disputes.
//   Stones left on the board score as alive. If players disagree about dead
//   stones they should simply keep playing ("play them out"): resume the game
//   instead of passing and capture the disputed groups, then pass again.
//
// This module follows the Table Sixteen shared contract:
//   id, name, min, max, create, legal, apply, result, view, bot, render.
// No DOM is touched at import time. All state is plain JSON.

export const id = 'go';
export const name = 'Go';
export const min = 2;
export const max = 2;

const SIZE = 9;
const CELLS = SIZE * SIZE;
const EMPTY = 0;
const BLACK = 1; // seat 0
const WHITE = 2; // seat 1
const KOMI = 5.5; // compensation for White (Black moves first)

const COLOR_NAME = { [BLACK]: 'Black', [WHITE]: 'White' };
const COLUMN_LETTERS = 'ABCDEFGHJ'; // Go convention skips the letter I

// Orthogonal neighbours per intersection, precomputed once.
const NEIGHBORS = (() => {
  const out = [];
  for (let i = 0; i < CELLS; i++) {
    const r = Math.floor(i / SIZE);
    const c = i % SIZE;
    const list = [];
    if (r > 0) list.push(i - SIZE);
    if (r < SIZE - 1) list.push(i + SIZE);
    if (c > 0) list.push(i - 1);
    if (c < SIZE - 1) list.push(i + 1);
    out.push(list);
  }
  return out;
})();

// Hoshi (star points) for a 9x9 board: 3-3 points plus tengen.
const STAR_POINTS = new Set([
  2 * SIZE + 2,
  2 * SIZE + 6,
  6 * SIZE + 2,
  6 * SIZE + 6,
  4 * SIZE + 4,
]);

function seatColor(seat) {
  return seat === 0 ? BLACK : WHITE;
}

function boardKey(board) {
  return board.join('');
}

export function coordName(i) {
  const r = Math.floor(i / SIZE);
  const c = i % SIZE;
  return `${COLUMN_LETTERS[c]}${SIZE - r}`;
}

/** Flood-fill the connected group of same-colour stones containing `start`. */
function collectGroup(board, start) {
  const color = board[start];
  const stones = [];
  const libs = new Set();
  const seen = new Set([start]);
  const stack = [start];
  while (stack.length) {
    const i = stack.pop();
    stones.push(i);
    for (const j of NEIGHBORS[i]) {
      const v = board[j];
      if (v === EMPTY) libs.add(j);
      else if (v === color && !seen.has(j)) {
        seen.add(j);
        stack.push(j);
      }
    }
  }
  return { stones, libs };
}

/**
 * Simulate placing `color` at `i`. Returns { board, captured } or null when
 * the move is not physically possible (occupied, or suicide after captures).
 */
function simulate(board, i, color) {
  if (board[i] !== EMPTY) return null;
  const opp = color === BLACK ? WHITE : BLACK;
  const next = board.slice();
  next[i] = color;
  const captured = [];
  const seen = new Set();
  for (const j of NEIGHBORS[i]) {
    if (next[j] === opp && !seen.has(j)) {
      const g = collectGroup(next, j);
      for (const s of g.stones) seen.add(s);
      if (g.libs.size === 0) {
        for (const s of g.stones) {
          next[s] = EMPTY;
          captured.push(s);
        }
      }
    }
  }
  if (collectGroup(next, i).libs.size === 0) return null; // suicide
  return { board: next, captured };
}

// ---------------------------------------------------------------- state ---

export function create(n, rng = Math.random) {
  // `n` is the number of seats (always 2 for Go); the board is fixed 9x9.
  const seats = Number.isInteger(n) ? n : min;
  const board = new Array(CELLS).fill(EMPTY);
  return {
    size: SIZE,
    board,
    turn: 0, // zero-based seat of the active player; seat 0 is Black
    moveCount: 0, // stones and passes played so far
    passes: 0, // consecutive passes by the current player chain
    captures: [0, 0], // stones captured BY each seat
    last: null, // last move: intersection index, 'pass', or null
    history: [boardKey(board)], // every board position that has occurred
    over: false,
    rng: null, // rng is passed per call, never stored (keep state JSON-safe)
  };
}

function isOver(state) {
  return state.passes >= 2 || state.over === true;
}

// ---------------------------------------------------------------- moves ---

/** Legal moves for the current player: { pass: true } and { cell: i }. */
export function legal(state) {
  if (!state || isOver(state)) return [];
  const color = seatColor(state.turn);
  const history = new Set(state.history);
  const moves = [{ pass: true }];
  for (let i = 0; i < CELLS; i++) {
    if (state.board[i] !== EMPTY) continue;
    const sim = simulate(state.board, i, color);
    if (!sim) continue; // suicide
    if (history.has(boardKey(sim.board))) continue; // positional superko
    moves.push({ cell: i });
  }
  return moves;
}

function assertPlayable(state) {
  if (!state) throw new Error('no state');
  if (isOver(state)) throw new Error('game is already over');
}

function assertShape(move) {
  if (!move || typeof move !== 'object') throw new Error('move must be an object');
  if (move.pass !== undefined && typeof move.pass !== 'boolean') {
    throw new Error('move.pass must be a boolean');
  }
  if (move.cell !== undefined) {
    if (!Number.isInteger(move.cell) || move.cell < 0 || move.cell >= CELLS) {
      throw new Error('move.cell is out of range');
    }
  }
  if (move.pass !== true && move.cell === undefined) {
    throw new Error('move must be a pass or place a stone');
  }
  if (move.pass === true && move.cell !== undefined) {
    throw new Error('move must be either a pass or a stone, not both');
  }
}

export function apply(state, move) {
  assertPlayable(state);
  assertShape(move);

  if (move.pass === true) {
    const next = {
      size: state.size,
      board: state.board.slice(),
      turn: state.turn === 0 ? 1 : 0,
      moveCount: state.moveCount + 1,
      passes: state.passes + 1,
      captures: state.captures.slice(),
      last: 'pass',
      history: state.history.concat(boardKey(state.board)),
      over: false,
    };
    next.over = next.passes >= 2;
    return next;
  }

  const i = move.cell;
  const color = seatColor(state.turn);
  if (state.board[i] !== EMPTY) throw new Error(`${coordName(i)} is already occupied`);
  const sim = simulate(state.board, i, color);
  if (!sim) throw new Error(`${coordName(i)} would be suicide`);
  if (state.history.includes(boardKey(sim.board))) {
    throw new Error(`${coordName(i)} would repeat an earlier position (superko)`);
  }

  const next = {
    size: state.size,
    board: sim.board,
    turn: state.turn === 0 ? 1 : 0,
    moveCount: state.moveCount + 1,
    passes: 0,
    captures: state.captures.slice(),
    last: i,
    history: state.history.concat(boardKey(sim.board)),
    over: false,
  };
  if (sim.captured.length > 0) {
    next.captures[state.turn] += sim.captured.length;
  }
  return next;
}

// -------------------------------------------------------------- scoring --

/**
 * Chinese area score: stones on board + empty regions bordered by one colour.
 * Returns { black, white, dame } with black/white as plain point counts
 * (komi not included here).
 */
export function areaScore(board) {
  let black = 0;
  let white = 0;
  let dame = 0;
  for (let i = 0; i < CELLS; i++) {
    if (board[i] === BLACK) black++;
    else if (board[i] === WHITE) white++;
  }
  const seen = new Set();
  for (let i = 0; i < CELLS; i++) {
    if (board[i] !== EMPTY || seen.has(i)) continue;
    // Flood-fill the empty region and note its bordering colours.
    const region = [];
    const stack = [i];
    seen.add(i);
    let borderBlack = false;
    let borderWhite = false;
    while (stack.length) {
      const j = stack.pop();
      region.push(j);
      for (const k of NEIGHBORS[j]) {
        const v = board[k];
        if (v === EMPTY) {
          if (!seen.has(k)) {
            seen.add(k);
            stack.push(k);
          }
        } else if (v === BLACK) borderBlack = true;
        else borderWhite = true;
      }
    }
    if (borderBlack && !borderWhite) black += region.length;
    else if (borderWhite && !borderBlack) white += region.length;
    else dame += region.length;
  }
  return { black, white, dame };
}

export function result(state) {
  if (!state || state.passes < 2) return null;
  const { black, white, dame } = areaScore(state.board);
  const blackScore = black;
  const whiteScore = white + KOMI;
  let winners;
  let margin;
  if (blackScore > whiteScore) {
    winners = [0];
    margin = blackScore - whiteScore;
  } else if (whiteScore > blackScore) {
    winners = [1];
    margin = whiteScore - blackScore;
  } else {
    winners = []; // possible only if komi were a whole number
    margin = 0;
  }
  const scoreLine = `Black ${blackScore} — White ${whiteScore} (area scoring, ${KOMI} komi for White)`;
  const summary = winners.length === 0
    ? `Draw after two passes. ${scoreLine}.`
    : `${COLOR_NAME[winners[0] === 0 ? BLACK : WHITE]} wins by ${margin} point${margin === 1 ? '' : 's'} after two passes. ${scoreLine}. ` +
      'Stones left on the board score as alive; if you disagree about dead stones, resume play and capture them.';
  return { winners, summary };
}

// ----------------------------------------------------------------- view --

export function view(state, seat) {
  const seated = Number.isInteger(seat);
  const over = isOver(state);
  const scores = areaScore(state.board);
  return {
    size: state.size,
    board: state.board.slice(),
    turn: state.turn,
    moveCount: state.moveCount,
    passes: state.passes,
    captures: state.captures.slice(),
    last: state.last,
    over,
    komi: KOMI,
    colorNames: { [BLACK]: COLOR_NAME[BLACK], [WHITE]: COLOR_NAME[WHITE] },
    // Live estimate (area scoring with komi), shown as guidance only.
    estimate: { black: scores.black, white: scores.white + KOMI, dame: scores.dame },
    seat: seated ? seat : null,
    yourColor: seated ? seatColor(seat) : null,
    yourColorName: seated ? COLOR_NAME[seatColor(seat)] : null,
    yourTurn: seated && state.turn === seat && !over,
  };
}

// ------------------------------------------------------------------ bot --

/** True when every orthogonal neighbour of `i` holds a stone of `color`. */
function isEye(board, i, color) {
  for (const j of NEIGHBORS[i]) {
    if (board[j] !== color) return false;
  }
  return true;
}

/**
 * Heuristic value of a candidate stone move. Higher is better:
 * captures dominate, then rescuing/threatening groups in atari, then
 * connecting and taking useful shape. Filling own eyes and self-atari are
 * heavily penalised so the bot can pass a finished position.
 */
function evaluateMove(state, i, sim, color, opp) {
  const board = state.board;
  let s = 0;
  const captured = sim.captured.length;
  s += captured * 12;

  // Adjacent enemy groups left with exactly one liberty are under threat.
  const seenEnemy = new Set();
  for (const j of NEIGHBORS[i]) {
    if (sim.board[j] === opp && !seenEnemy.has(j)) {
      const g = collectGroup(sim.board, j);
      for (const x of g.stones) seenEnemy.add(x);
      if (g.libs.size === 1) s += 5 + g.stones.length * 0.5;
    }
  }

  // Contact counts, computed first: staying connected matters more than
  // touching the enemy.
  let ownN = 0;
  let oppN = 0;
  for (const j of NEIGHBORS[i]) {
    if (board[j] === color) ownN++;
    else if (board[j] === opp) oppN++;
  }
  s += ownN * 1.8 + oppN * 0.6;

  // Own group shape after the move.
  const own = collectGroup(sim.board, i);
  const libs = own.libs.size;
  if (captured === 0 && libs === 1) s -= 14; // pointless self-atari
  else s += Math.min(libs, 6) * 0.9;
  // Loose contact stones near enemy walls get eaten: penalise thin moves.
  if (captured === 0 && oppN >= 2 && libs <= 3) s -= (3 - libs) * 2;

  // Rescue: an adjacent own group was in atari and this move gives it air.
  const seenOwn = new Set();
  let rescued = false;
  for (const j of NEIGHBORS[i]) {
    if (board[j] === color && !seenOwn.has(j)) {
      const g = collectGroup(board, j);
      for (const x of g.stones) seenOwn.add(x);
      if (g.libs.size === 1 && libs >= 2) rescued = true;
    }
  }
  if (rescued) s += 8;

  // Never fill one's own eye.
  if (isEye(board, i, color)) s -= 40;

  // Shape: the first line is weak, the centre and third/fourth lines good.
  const r = Math.floor(i / SIZE);
  const c = i % SIZE;
  const edge = Math.min(r, SIZE - 1 - r, c, SIZE - 1 - c);
  if (edge === 0) s -= 3;
  else if (edge === 1) s -= 0.6;
  else s += 0.7;

  // Opening: spread out towards the middle and side stars.
  if (state.moveCount < 16) {
    const d = Math.max(Math.abs(r - 4), Math.abs(c - 4));
    s += (4 - d) * 0.35;
    if (edge === 2 || edge === 3) s += 0.4;
    if (STAR_POINTS.has(i)) s += 0.3;
  }

  // Late game: nudge towards ending instead of aimlessly filling territory.
  if (state.moveCount > 140) s -= 1.5;

  return s;
}

const PLAY_STRONG = 8; // captures / rescues are always worth playing
const PLAY_OK = 2.5; // constructive shape beats passing
const HARD_PASS_AFTER = 240; // safety valve: stop without captures

export function bot(state, rng = Math.random) {
  const moves = legal(state);
  if (moves.length === 0) return null;
  const stones = moves.filter((m) => Number.isInteger(m.cell));
  if (stones.length === 0) return { pass: true };

  const color = seatColor(state.turn);
  const opp = color === BLACK ? WHITE : BLACK;
  const scored = [];
  for (const m of stones) {
    const sim = simulate(state.board, m.cell, color);
    if (!sim) continue; // legal() already filtered these, kept for safety
    scored.push({ move: m, score: evaluateMove(state, m.cell, sim, color, opp) });
  }
  if (scored.length === 0) return { pass: true };

  scored.sort((a, b) => b.score - a.score || a.move.cell - b.move.cell);
  const best = scored[0];

  if (best.score >= PLAY_STRONG) return best.move;
  if (state.moveCount >= HARD_PASS_AFTER) return { pass: true };
  if (best.score >= PLAY_OK) {
    // Deterministic tie breaking among equally good moves given the rng.
    const top = scored.filter((x) => x.score > best.score - 1e-9);
    return top[Math.floor(rng() * top.length) % top.length].move;
  }
  return { pass: true };
}

// --------------------------------------------------------------- render --

let styleInjected = false;

const CSS = `
.go-root { --go-board: #d9a95f; --go-line: #4a3416; --go-card: #f7f1e3;
  --go-ink: #241d10; font-family: system-ui, sans-serif; color: var(--go-ink);
  background: var(--go-card); border-radius: 10px; padding: 12px;
  max-width: 560px; }
.go-root .go-status { margin: 0 0 8px; font-weight: 600; min-height: 1.4em; }
.go-root .go-meta { margin: 0 0 10px; font-size: 0.9em; }
.go-root .go-board { display: grid; grid-template-columns: repeat(9, 1fr);
  gap: 0; width: 100%; max-width: 520px; aspect-ratio: 1 / 1; margin: 0 auto;
  background: var(--go-board); border: 2px solid #8a6a33; border-radius: 6px;
  touch-action: manipulation; }
.go-root .go-cell { position: relative; aspect-ratio: 1 / 1; border: 0; padding: 0;
  background: transparent; cursor: pointer; min-width: 0; min-height: 0; }
.go-root .go-cell:disabled { cursor: default; }
.go-root .go-cell:focus-visible { outline: 3px solid #1a1a1a; outline-offset: -3px; }
.go-root .go-line { position: absolute; background: var(--go-line); }
.go-root .go-line-h { height: 2px; top: calc(50% - 1px); }
.go-root .go-line-v { width: 2px; left: calc(50% - 1px); }
.go-root .go-star { position: absolute; width: 22%; height: 22%; left: 39%; top: 39%;
  border-radius: 50%; background: var(--go-line); }
.go-root .go-stone { position: absolute; width: 84%; height: 84%; left: 8%; top: 8%;
  border-radius: 50%; }
.go-root .go-stone-black { background: radial-gradient(circle at 35% 30%, #555, #111 60%); }
.go-root .go-stone-white { background: radial-gradient(circle at 35% 30%, #fff, #ddd 70%);
  border: 1px solid #999; box-sizing: border-box; }
.go-root .go-last .go-stone { box-shadow: 0 0 0 3px #e0b400; }
.go-root .go-hint { position: absolute; width: 40%; height: 40%; left: 30%; top: 30%;
  border-radius: 50%; border: 2px dashed rgba(0,0,0,0.55); }
.go-root .go-controls { display: flex; gap: 10px; align-items: center; margin-top: 10px;
  flex-wrap: wrap; }
.go-root .go-pass { padding: 8px 16px; font-size: 1em; border-radius: 6px;
  border: 2px solid #4a3416; background: #fff; color: var(--go-ink); cursor: pointer; }
.go-root .go-pass:disabled { opacity: 0.5; cursor: default; }
.go-root .go-rules { margin-top: 10px; font-size: 0.9em; }
.go-root .go-rules summary { font-weight: 600; cursor: pointer; }
@media (max-width: 480px) {
  .go-root { padding: 8px; }
  .go-root .go-status { font-size: 0.95em; }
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
  wrap.className = 'go-root';
  root.appendChild(wrap);

  const status = document.createElement('p');
  status.className = 'go-status';
  status.setAttribute('aria-live', 'polite');
  wrap.appendChild(status);

  const meta = document.createElement('p');
  meta.className = 'go-meta';
  wrap.appendChild(meta);

  const turnName = view.colorNames[view.turn] || 'Player';
  if (view.over) {
    status.textContent = 'Game over — two passes in a row. See the final score below.';
  } else if (view.yourTurn) {
    status.textContent = `Your turn — you are ${view.yourColorName}. Tap an intersection, or pass.`;
  } else if (view.seat === null) {
    status.textContent = `Watching: ${turnName} to move.`;
  } else {
    status.textContent = `Waiting for ${turnName} to move…`;
  }
  meta.textContent =
    `Captures — Black ${view.captures[0]}, White ${view.captures[1]}. ` +
    `Estimate: Black ${view.estimate.black}, White ${view.estimate.white} (incl. ${view.komi} komi).` +
    (view.passes === 1 && !view.over ? ' One pass has been played; another ends the game.' : '');

  const canPlay = view.yourTurn && moves.length > 0;
  const cellMoves = new Set(moves.filter((m) => Number.isInteger(m.cell)).map((m) => m.cell));

  const boardEl = document.createElement('div');
  boardEl.className = 'go-board';
  boardEl.setAttribute('role', 'group');
  boardEl.setAttribute('aria-label', `Go board, ${view.size} by ${view.size}`);
  wrap.appendChild(boardEl);

  for (let i = 0; i < view.size * view.size; i++) {
    const r = Math.floor(i / view.size);
    const c = i % view.size;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'go-cell';
    const value = view.board[i];
    const label = `${coordName(i)}: `;
    let description;
    if (value === EMPTY) description = 'empty';
    else description = `${view.colorNames[value]} stone`;
    if (view.last === i) description += ', last move';

    // Grid lines: half-segments towards each neighbour that exists.
    const lineColor = 'go-line';
    if (c > 0) addLine(btn, `${lineColor} go-line-h`, 'left', '0', '50%');
    if (c < view.size - 1) addLine(btn, `${lineColor} go-line-h`, 'right', '50%', '0');
    if (r > 0) addLine(btn, `${lineColor} go-line-v`, 'top', '0', '50%');
    if (r < view.size - 1) addLine(btn, `${lineColor} go-line-v`, 'bottom', '50%', '0');
    if (STAR_POINTS.has(i) && value === EMPTY) {
      const star = document.createElement('span');
      star.className = 'go-star';
      btn.appendChild(star);
    }

    btn.setAttribute('aria-label', `${label}${description}`);
    if (value !== EMPTY) {
      const stone = document.createElement('span');
      stone.className = `go-stone go-stone-${value === BLACK ? 'black' : 'white'}`;
      btn.appendChild(stone);
      if (view.last === i) btn.classList.add('go-last');
    }
    const playable = canPlay && cellMoves.has(i);
    btn.disabled = !playable;
    if (playable) {
      btn.addEventListener('click', () => send({ cell: i }));
    }
    boardEl.appendChild(btn);
  }

  const controls = document.createElement('div');
  controls.className = 'go-controls';
  wrap.appendChild(controls);

  const passBtn = document.createElement('button');
  passBtn.type = 'button';
  passBtn.className = 'go-pass';
  const canPass = canPlay && moves.some((m) => m.pass === true);
  passBtn.textContent = 'Pass';
  passBtn.disabled = !canPass;
  passBtn.title = 'Skip your turn. Two passes in a row end the game.';
  if (canPass) passBtn.addEventListener('click', () => send({ pass: true }));
  controls.appendChild(passBtn);

  const rules = document.createElement('details');
  rules.className = 'go-rules';
  const sum = document.createElement('summary');
  sum.textContent = 'Rules';
  rules.appendChild(sum);
  const body = document.createElement('div');
  body.innerHTML =
    '<p>Black (seat 1) moves first. Players alternate placing one stone on any empty ' +
    'intersection. Stones of one colour that are orthogonally connected form a group; ' +
    'a group with no empty neighbouring intersections (<em>liberties</em>) is captured ' +
    'and removed from the board.</p>' +
    '<p><strong>Suicide is illegal:</strong> you may not play a move that leaves your own ' +
    'stone or group with zero liberties, unless it captures enemy stones first.</p>' +
    '<p><strong>Ko and superko:</strong> a move may not recreate any earlier board position ' +
    'of this game. This forbids immediate ko recaptures and every repetition cycle.</p>' +
    '<p><strong>Ending:</strong> anyone may pass. When both players pass in a row the game ' +
    'ends and scoring begins.</p>' +
    '<p><strong>Scoring (Chinese area rules):</strong> each stone on the board counts one ' +
    'point, and every empty region bordered by exactly one colour counts for that colour. ' +
    'Regions touching both colours count for nobody. White receives ' +
    '<strong>5.5 komi</strong>, so there are no draws.</p>' +
    '<p><strong>Dead stones:</strong> this table does not arbitrate dead-or-alive disputes; ' +
    'stones left on the board score as alive. If you disagree about which stones are dead, ' +
    '<em>play them out</em>: do not accept the two-pass ending, resume play instead, and ' +
    'capture the disputed groups on the board. Once the captures settle the status of every ' +
    'group, pass again to score.</p>';
  rules.appendChild(body);
  wrap.appendChild(rules);
}

function addLine(parent, className, side, from, to) {
  const line = document.createElement('span');
  line.className = className;
  if (side === 'left' || side === 'right') {
    line.style.left = from;
    line.style.right = to;
  } else {
    line.style.top = from;
    line.style.bottom = to;
  }
  parent.appendChild(line);
}
