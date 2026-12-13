// Backgammon — original two-player implementation for Table Sixteen.
// No commercial boards, branding or assets. Single game, no doubling cube.
//
// Rules (inline, original wording):
// - Two seats on 24 points. Seat 0 ("Ivory") moves from point 24 down to
//   point 1 and bears off on points 1-6. Seat 1 ("Onyx") moves from point 1
//   up to point 24 and bears off on points 19-24. Standard opening layout:
//   2 / 5 / 3 / 5 checkers on the 24 / 13 / 8 / 6 points of each side.
// - Each turn a player rolls two dice and moves checkers according to the
//   roll. Different dice move two different checkers (or one checker in two
//   steps for doubles); a double lets the value be played up to four times.
// - A point holding two or more enemy checkers is blocked and cannot be
//   landed on. Landing on a single enemy checker hits it to the bar.
// - A hit checker must re-enter on the opponent's home board before any
//   other move; if every entry point is blocked the whole turn is forfeited
//   (a pass).
// - Both dice must be used when possible; if only one die can be played the
//   higher die must be used.
// - Checkers may only bear off once all fifteen are in the home board. A die
//   exactly matching the point bears that checker off; a higher die may bear
//   off only when no checker stands on a higher point.
// - First player to bear off all fifteen checkers wins. No doubling cube.
//
// Board encoding: board[i] holds checkers on point i+1 (i = 0..23). Positive
// counts belong to seat 0, negative to seat 1.
// Move encoding (JSON):
//   {type:'roll'}                       roll the dice at the start of a turn
//   {type:'move', steps:[{from,to}]}    from/to are 0..23 for points, -1 for
//                                       the bar and 24 for borne off
//   {type:'pass'}                      forfeit the turn (no legal move)
//
// Determinism: apply() never calls Math.random. The dice for a roll are
// derived from a seed carried inside the state (seeded once from the server
// rng in create()), so the same state always yields the same dice and the
// seeded bot tournaments replay identically. The seed is never exposed by
// view(), so clients cannot predict upcoming rolls.

export const id = 'backgammon';
export const name = 'Backgammon';
export const min = 2;
export const max = 2;

export const rules =
  'Classic two-player backgammon without the doubling cube. Roll two dice ' +
  'each turn and move according to the roll: doubles play the value up to ' +
  'four times, both dice must be used when possible, and if only one die can ' +
  'be played the higher must be. Points with two or more enemy checkers are ' +
  'blocked; landing on a lone enemy checker hits it to the bar, and hit ' +
  'checkers must re-enter on the opponent home board before anything else ' +
  '(a fully blocked entry forfeits the turn). Bear off once all fifteen ' +
  'checkers are home: an exact die bears off, a higher die only when no ' +
  'checker stands on a higher point. First to bear off all fifteen wins.';

const NAMES = ['Ivory', 'Onyx'];
const BAR = -1;
const OFF = 24;
const CHECKERS = 15;

const seatOf = (v) => (v > 0 ? 0 : 1);
const other = (seat) => (seat === 0 ? 1 : 0);

// Seat 0 moves toward decreasing indices (24 -> 1) and bears off on 1-6
// (indices 0-5). Seat 1 moves toward increasing indices and bears off on
// indices 18-23.
const inHome = (seat, i) => (seat === 0 ? i <= 5 : i >= 18);
// "Higher" means farther from bearing off.
const isHigher = (seat, a, b) => (seat === 0 ? a > b : a < b);
// Distance of point index i from the bear-off edge (1 for the first point).
const distOf = (seat, i) => (seat === 0 ? i + 1 : 24 - i);

function initialBoard() {
  const board = new Array(24).fill(0);
  // Seat 0 (Ivory, moves 24 -> 1): 2@24, 5@13, 3@8, 5@6.
  board[23] = 2;
  board[12] = 5;
  board[7] = 3;
  board[5] = 5;
  // Seat 1 (Onyx, moves 1 -> 24): mirror image, 2@1, 5@12, 3@17, 5@19.
  board[0] = -2;
  board[11] = -5;
  board[16] = -3;
  board[18] = -5;
  return board;
}

export function create(n, rng = Math.random) {
  if (n !== min && n !== max) throw new Error(`backgammon supports ${min} players only`);
  const seed = Math.floor(rng() * 4294967296) >>> 0;
  return {
    turn: 0,
    board: initialBoard(),
    bar: [0, 0],
    off: [0, 0],
    dice: null, // null until the turn player rolls
    seed,
    turnNo: 1,
  };
}

// ---------- dice ----------

// mulberry32 step; returns the raw state word.
function rngNext(a) {
  a = (a + 0x6d2b79f5) >>> 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { v: ((t ^ (t >>> 14)) >>> 0) / 4294967296, a };
}

function rollFromSeed(seed) {
  let r = rngNext(seed >>> 0);
  const d1 = 1 + Math.floor(r.v * 6);
  r = rngNext(r.a);
  const d2 = 1 + Math.floor(r.v * 6);
  return { dice: [d1, d2], seed: r.a };
}

// ---------- move generation ----------

function clonePos(pos) {
  return {
    board: pos.board.slice(),
    bar: pos.bar.slice(),
    off: pos.off.slice(),
  };
}

// Where a checker may legally land, given a position and a landing index.
// Returns null when blocked, or { hit: boolean }.
function landing(pos, seat, to) {
  const v = pos.board[to];
  if (v === 0) return { hit: false };
  if (seatOf(v) === seat) return { hit: false };
  if (Math.abs(v) === 1) return { hit: true };
  return null; // blocked by 2+ enemy checkers
}

// All landing indices for one die value from source `from` (-1 = bar).
function targetsFor(pos, seat, from, d) {
  const out = [];
  if (from === BAR) {
    // Re-entry inside the opponent home board is mandatory while on the bar.
    const to = seat === 0 ? 24 - d : d - 1;
    const land = landing(pos, seat, to);
    if (land) out.push({ to, hit: land.hit });
    return out;
  }
  const allHome = pos.board.every((v, i) =>
    v === 0 || seatOf(v) !== seat || inHome(seat, i),
  );
  if (allHome && pos.bar[seat] === 0) {
    const dist = distOf(seat, from);
    if (d === dist) return [{ to: OFF, hit: false }];
    if (d > dist) {
      // A higher die may bear off only when no checker sits on a higher
      // point of the home board.
      let higher = false;
      for (let i = 0; i < 24; i++) {
        if (!inHome(seat, i)) continue;
        const v = pos.board[i];
        if (v !== 0 && seatOf(v) === seat && isHigher(seat, i, from)) {
          higher = true;
          break;
        }
      }
      if (!higher) return [{ to: OFF, hit: false }];
      return [];
    }
  }
  const to = seat === 0 ? from - d : from + d;
  if (to < 0 || to > 23) return [];
  const land = landing(pos, seat, to);
  if (land) out.push({ to, hit: land.hit });
  return out;
}

// All sources the player may move from right now. While any checker is on
// the bar the bar is the only source (mandatory entry).
function sourcesFor(pos, seat) {
  if (pos.bar[seat] > 0) return [BAR];
  const out = [];
  for (let i = 0; i < 24; i++) {
    const v = pos.board[i];
    if (v !== 0 && seatOf(v) === seat) out.push(i);
  }
  return out;
}

function applyStep(pos, seat, from, to) {
  if (from === BAR) pos.bar[seat] -= 1;
  else pos.board[from] += seat === 0 ? -1 : 1;
  if (to === OFF) {
    pos.off[seat] += 1;
  } else {
    if (pos.board[to] === (seat === 0 ? -1 : 1)) {
      // Hit: the lone enemy checker goes to the bar.
      pos.board[to] = 0;
      pos.bar[other(seat)] += 1;
    }
    pos.board[to] += seat === 0 ? 1 : -1;
  }
}

// Depth-first search over die orders. Each result: { steps, diceUsed, pos }.
// `diceLeft` is never mutated: each branch passes a fresh array without the
// die it played, which also guarantees termination. When no remaining die
// can be played, the current (maximal) sequence is recorded as a result.
function dfsSequences(pos, seat, diceLeft, prefixSteps, diceUsed, acc) {
  if (diceLeft.length === 0) {
    acc.push({ steps: prefixSteps.slice(), diceUsed: diceUsed.slice(), pos: clonePos(pos) });
    return;
  }
  let extended = false;
  for (const from of sourcesFor(pos, seat)) {
    for (let k = 0; k < diceLeft.length; k++) {
      const d = diceLeft[k];
      for (const { to, hit } of targetsFor(pos, seat, from, d)) {
        extended = true;
        const next = clonePos(pos);
        applyStep(next, seat, from, to);
        const rest = diceLeft.slice(0, k).concat(diceLeft.slice(k + 1));
        prefixSteps.push({ from, to, hit });
        diceUsed.push(d);
        dfsSequences(next, seat, rest, prefixSteps, diceUsed, acc);
        prefixSteps.pop();
        diceUsed.pop();
      }
    }
  }
  if (!extended) {
    // No die can be played from here: stop with what we have.
    acc.push({ steps: prefixSteps.slice(), diceUsed: diceUsed.slice(), pos: clonePos(pos) });
  }
}

function posKey(pos) {
  return (
    pos.board.join(',') + '|' + pos.bar.join(',') + '|' + pos.off.join(',')
  );
}

// Generate every distinct legal turn sequence for the current dice.
function genSequences(state) {
  const seat = state.turn;
  const [a, b] = state.dice;
  const acc = [];
  const start = { board: state.board, bar: state.bar, off: state.off };
  if (a === b) {
    dfsSequences(start, seat, [a, a, a, a], [], [], acc);
  } else {
    const hi = Math.max(a, b);
    const lo = Math.min(a, b);
    dfsSequences(start, seat, [hi, lo], [], [], acc);
    dfsSequences(start, seat, [lo, hi], [], [], acc);
  }
  if (acc.length === 0) return [];

  // Use as many dice as possible.
  const maxLen = acc.reduce((m, s) => Math.max(m, s.steps.length), 0);
  if (maxLen === 0) return [];
  let list = acc.filter((s) => s.steps.length === maxLen);

  // If only one die can be played, the higher die must be used.
  if (a !== b && maxLen === 1) {
    const hi = Math.max(a, b);
    const withHi = list.filter((s) => s.diceUsed[0] === hi);
    if (withHi.length > 0) list = withHi;
  }

  // Dedupe by resulting position; keep the first found (deterministic order).
  const byKey = new Map();
  for (const seq of list) {
    const key = posKey(seq.pos);
    if (!byKey.has(key)) byKey.set(key, seq);
  }

  return [...byKey.values()].map((s) => ({ steps: s.steps.map(({ from, to }) => ({ from, to })) }));
}

// ---------- contract ----------

export function legal(state) {
  if (result(state)) return [];
  if (!Array.isArray(state.dice) || state.dice.length !== 2) {
    return [{ type: 'roll' }];
  }
  const seqs = genSequences(state);
  if (seqs.length === 0) return [{ type: 'pass' }];
  return seqs.map((s) => ({ type: 'move', steps: s.steps }));
}

function assertTurn(state, move) {
  if (!state || !move || typeof move !== 'object') {
    throw new Error('invalid move');
  }
}

export function apply(state, move) {
  assertTurn(state, move);
  if (result(state)) throw new Error('game is over');
  const seat = state.turn;

  if (move.type === 'roll') {
    if (state.dice !== null && state.dice !== undefined) {
      throw new Error('dice already rolled this turn');
    }
    const { dice, seed } = rollFromSeed(state.seed);
    return { ...state, dice, seed };
  }

  if (state.dice === null || state.dice === undefined) {
    throw new Error('roll the dice first');
  }

  if (move.type === 'pass') {
    if (genSequences(state).length > 0) throw new Error('a legal move exists; pass is not allowed');
    return endTurn(state);
  }

  if (move.type !== 'move' || !Array.isArray(move.steps) || move.steps.length === 0) {
    throw new Error('invalid move');
  }

  // The authoritative check: the sequence must be one of the canonical
  // legal sequences for this roll (maximum dice used, higher-die rule).
  const canonical = genSequences(state);
  const norm = (steps) => JSON.stringify(steps.map(({ from, to }) => ({ from, to })));
  const key = norm(move.steps);
  if (!canonical.some((c) => norm(c.steps) === key)) {
    throw new Error('move is not among the legal sequences for this roll');
  }

  // Replay the canonical sequence to build the new position. Sources are
  // re-checked defensively even though canonical sequences are sound.
  const pos = { board: state.board.slice(), bar: state.bar.slice(), off: state.off.slice() };
  for (const step of move.steps) {
    if (!step || !Number.isInteger(step.from) || !Number.isInteger(step.to)) {
      throw new Error('invalid step');
    }
    const { from, to } = step;
    if (from === BAR) {
      if (pos.bar[seat] <= 0) throw new Error('no checker on the bar');
    } else {
      if (from < 0 || from > 23) throw new Error('source off the board');
      const v = pos.board[from];
      if (v === 0 || seatOf(v) !== seat) throw new Error('source point has no movable checker');
    }
    applyStep(pos, seat, from, to);
  }

  const next = endTurn(state);
  next.board = pos.board;
  next.bar = pos.bar;
  next.off = pos.off;
  return next;
}

function endTurn(state) {
  return {
    ...state,
    board: state.board.slice(),
    bar: state.bar.slice(),
    off: state.off.slice(),
    dice: null,
    turn: other(state.turn),
    turnNo: state.turnNo + 1,
  };
}

// ---------- scoring ----------

export function pips(state, seat) {
  let total = state.bar[seat] * 25;
  for (let i = 0; i < 24; i++) {
    const v = state.board[i];
    if (v === 0 || seatOf(v) !== seat) continue;
    total += Math.abs(v) * distOf(seat, i);
  }
  return total;
}

export function result(state) {
  for (let seat = 0; seat < 2; seat++) {
    if (state.off[seat] >= CHECKERS) {
      const opp = other(seat);
      let flavor = '';
      if (state.off[opp] === 0) {
        flavor = pips(state, opp) > 70 ? ' (backgammon)' : ' (gammon)';
      } else if (state.off[opp] < CHECKERS / 3) {
        flavor = ' (gammon)';
      }
      return {
        winners: [seat],
        summary: `${NAMES[seat]} bears off all fifteen checkers and wins${flavor}.`,
      };
    }
  }
  return null;
}

// ---------- view ----------

export function view(state, seat) {
  const s = Number.isInteger(seat) ? seat : 0;
  return {
    seat: s,
    turn: state.turn,
    turnNo: state.turnNo,
    board: state.board.slice(),
    bar: state.bar.slice(),
    off: state.off.slice(),
    dice: state.dice ? state.dice.slice() : null,
    names: NAMES.slice(),
    pips: [pips(state, 0), pips(state, 1)],
    phase: state.dice ? 'move' : 'roll',
    over: result(state) !== null,
  };
}

// ---------- bot ----------

// Evaluate a position from the perspective of `seat` (the side to move).
function scorePos(state, pos, seat, prevBarOpp) {
  const opp = other(seat);
  let score = 0;

  // Progress: borne-off checkers and pip differential.
  score += (pos.off[seat] - pos.off[opp]) * 40;
  let pipS = pos.bar[seat] * 25;
  let pipO = pos.bar[opp] * 25;
  let madeS = 0;
  let madeO = 0;
  for (let i = 0; i < 24; i++) {
    const v = pos.board[i];
    if (v === 0) continue;
    if (seatOf(v) === seat) {
      pipS += v * distOf(seat, i);
      if (v >= 2) {
        madeS++;
        score += 5; // a made point
        if (inHome(seat, i)) score += 6; // home-board point
        if (distOf(seat, i) === 4 || distOf(seat, i) === 5) score += 4; // 4/5-point
      } else {
        // Exposed blot: penalty grows with proximity to enemy checkers.
        let nearest = 24;
        for (let j = 0; j < 24; j++) {
          const w = pos.board[j];
          if (w !== 0 && seatOf(w) === opp) nearest = Math.min(nearest, Math.abs(j - i));
        }
        score -= 8 + Math.max(0, 16 - nearest) * 1.5;
      }
    } else {
      pipO += -v * distOf(opp, i);
      if (-v >= 2) madeO++;
    }
  }
  score -= pipS - pipO;
  score -= madeO * 4;

  // Consecutive made points (a prime) are valuable.
  let run = 0;
  for (let i = 0; i < 24; i++) {
    const v = pos.board[i];
    if (v !== 0 && seatOf(v) === seat && v >= 2) {
      run++;
      if (run >= 2) score += 5;
    } else {
      run = 0;
    }
  }

  // Anchors deep in the opponent home board.
  for (let i = 0; i < 24; i++) {
    const v = pos.board[i];
    if (v >= 2 && seat === 0 && i >= 18) score += 7;
    if (v <= -2 && seat === 1 && i <= 5) score += 7;
  }

  // Hitting and being hit.
  const barDiff = pos.bar[opp] - prevBarOpp;
  if (barDiff > 0) score += barDiff * 22;
  if (pos.bar[seat] > 0) score -= pos.bar[seat] * 18;

  return score;
}

export function bot(state, rng = Math.random) {
  const moves = legal(state);
  if (moves.length === 1) return moves[0];
  const seat = state.turn;
  const opp = other(seat);
  let best = null;
  let bestScore = -Infinity;
  const ties = [];
  for (const move of moves) {
    if (move.type !== 'move') return move; // roll or pass: only option anyway
    const pos = {
      board: state.board.slice(),
      bar: state.bar.slice(),
      off: state.off.slice(),
    };
    for (const step of move.steps) {
      applyStep(pos, seat, step.from, step.to);
    }
    const score = scorePos(state, pos, seat, state.bar[opp]);
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = move;
      ties.length = 0;
      ties.push(move);
    } else if (Math.abs(score - bestScore) <= 1e-9) {
      ties.push(move);
    }
  }
  if (best === null) return moves[0];
  if (ties.length === 1) return best;
  return ties[Math.floor(rng() * ties.length) % ties.length];
}

// ---------- rendering ----------

const CSS = `
.bg-root{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;
  font-family:system-ui,sans-serif;color:#eef2f7;}
.bg-main{display:flex;flex-direction:column;gap:8px;min-width:0;flex:1 1 480px;}
.bg-status{margin:0;font-weight:600;min-height:1.4em;}
.bg-dice{display:inline-flex;gap:6px;margin-left:8px;vertical-align:middle;}
.bg-die{display:inline-flex;align-items:center;justify-content:center;
  width:30px;height:30px;border-radius:6px;background:#f5f0e6;color:#1c2330;
  font-weight:700;border:2px solid #8b94a5;}
.bg-board{display:grid;grid-template-columns:repeat(12,1fr);
  border:5px solid #10151d;border-radius:10px;overflow:hidden;
  background:#2a3442;width:min(100%,640px);}
.bg-row{display:contents;}
.bg-point{position:relative;min-height:clamp(72px,14vw,132px);
  display:flex;flex-direction:column;align-items:center;
  padding:2px 0 0;border:0;margin:0;background:transparent;
  font:inherit;color:inherit;cursor:default;touch-action:manipulation;}
.bg-point.bg-top{flex-direction:column-reverse;padding:0 0 2px;}
.bg-point:nth-child(odd){background:#323e4e;}
.bg-point:nth-child(even){background:#2a3442;}
.bg-ptlabel{font-size:.62rem;opacity:.75;position:absolute;}
.bg-point:not(.bg-top) .bg-ptlabel{bottom:1px;}
.bg-point.bg-top .bg-ptlabel{top:1px;}
.bg-point.bg-active{cursor:pointer;}
.bg-point.bg-active:hover{background:#3d4c60;}
.bg-point:focus-visible{outline:3px solid #ffd166;outline-offset:-3px;z-index:2;}
.bg-point.bg-sel{background:#2f6e57;}
.bg-point.bg-dest{background:#3a5a4c;}
.bg-point.bg-dest::after{content:"";position:absolute;inset:30% 22%;
  border:3px dashed #ffd166;border-radius:8px;}
.bg-tri{position:absolute;left:14%;right:14%;height:62%;
  clip-path:polygon(50% 100%,0 0,100% 0);background:#46586e;pointer-events:none;}
.bg-top .bg-tri{clip-path:polygon(50% 0,0 100%,100% 100%);}
.bg-stack{position:relative;display:flex;flex-direction:column-reverse;
  align-items:center;gap:0;z-index:1;margin:auto 0;}
.bg-top .bg-stack{flex-direction:column;}
.bg-checker{width:clamp(14px,3vw,26px);height:clamp(14px,3vw,26px);
  border-radius:50%;margin:-6px 0;display:flex;align-items:center;
  justify-content:center;font-size:.66rem;font-weight:700;
  box-shadow:inset 0 -2px 3px rgba(0,0,0,.45),0 1px 2px rgba(0,0,0,.5);}
.bg-checker:first-child{margin:0;}
.bg-c0{background:radial-gradient(circle at 35% 30%,#fdf6e3,#c9b98a);color:#3a3320;}
.bg-c1{background:radial-gradient(circle at 35% 30%,#5b6472,#171b22);color:#dfe6ef;}
.bg-count{font-size:.72rem;font-weight:700;background:rgba(0,0,0,.55);
  border-radius:8px;padding:0 5px;margin:2px 0;}
.bg-side{display:flex;flex-direction:column;gap:10px;flex:1 1 200px;min-width:190px;}
.bg-panel{border:1px solid #55637a;border-radius:8px;padding:10px;
  display:flex;flex-direction:column;gap:8px;background:#1d2531;}
.bg-panel h3{margin:0;font-size:.95rem;}
.bg-tray{display:flex;align-items:center;gap:6px;font-size:.9rem;}
.bg-actions{display:flex;flex-wrap:wrap;gap:8px;}
.bg-actions button{min-height:44px;padding:6px 14px;border-radius:8px;
  border:1px solid #6b7b94;background:#2c3a4d;color:#eef2f7;font:inherit;
  font-weight:600;cursor:pointer;}
.bg-actions button:hover:not(:disabled){background:#3a4c64;}
.bg-actions button:disabled{opacity:.45;cursor:default;}
.bg-actions button:focus-visible{outline:3px solid #ffd166;outline-offset:2px;}
.bg-roll{background:#7a5b19!important;border-color:#c99a2e!important;}
.bg-roll:hover:not(:disabled){background:#96701f!important;}
.bg-hint{margin:0;font-size:.9rem;opacity:.9;min-height:1.3em;}
.bg-moves{display:flex;flex-direction:column;gap:6px;max-height:220px;overflow:auto;}
.bg-moves button{min-height:40px;padding:4px 10px;border-radius:8px;
  border:1px solid #55637a;background:#242f3e;color:#eef2f7;font:inherit;
  font-size:.88rem;cursor:pointer;text-align:left;}
.bg-moves button:hover{background:#31415a;}
.bg-moves button:focus-visible{outline:3px solid #ffd166;outline-offset:2px;}
.bg-legend{margin:0;font-size:.8rem;opacity:.75;}
@media (max-width:560px){
  .bg-point{min-height:64px;}
  .bg-checker{margin:-5px 0;}
}
`;

function ensureStyles(doc) {
  if (typeof doc.getElementById === 'function' && doc.getElementById('bg-styles')) return;
  if (typeof doc.createElement !== 'function' || !doc.head) return;
  const style = doc.createElement('style');
  style.id = 'bg-styles';
  style.textContent = CSS;
  doc.head.appendChild(style);
}

function pointLabel(i) {
  return String(i + 1);
}

function stepLabel(state, step) {
  const from = step.from === BAR ? 'Bar' : pointLabel(step.from);
  const to = step.to === OFF ? 'Off' : pointLabel(step.to);
  let mark = '';
  if (step.to !== OFF && step.from !== BAR) {
    const v = state.board[step.to];
    if (v !== 0 && seatOf(v) !== state.turn && Math.abs(v) === 1) mark = '*';
  }
  return `${from}/${to}${mark}`;
}

function moveLabel(state, move) {
  if (move.type === 'roll') return 'Roll dice';
  if (move.type === 'pass') return 'Pass (no legal move)';
  return move.steps.map((s) => stepLabel(state, s)).join('  ');
}

// Render playable DOM into root. moves is the legal move list for the local
// seat (empty for spectators/inactive seats); send(move) submits a move.
export function render(root, viewData, moves, send) {
  if (!root) throw new Error('render: root element required');
  const doc =
    root.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.createElement !== 'function') throw new Error('render: DOM required');
  if (typeof send !== 'function') throw new Error('render: send must be a function');
  ensureStyles(doc);

  const v = viewData || {};
  const board = Array.isArray(v.board) ? v.board : new Array(24).fill(0);
  const bar = Array.isArray(v.bar) ? v.bar : [0, 0];
  const off = Array.isArray(v.off) ? v.off : [0, 0];
  const names = Array.isArray(v.names) ? v.names : NAMES;
  const you = Number.isInteger(v.seat) ? v.seat : null;
  const turn = v.turn === 1 ? 1 : 0;
  const dice = Array.isArray(v.dice) ? v.dice : null;
  const list = Array.isArray(moves) ? moves : [];
  const interactive = list.length > 0 && you === turn;

  root.textContent = '';

  // Committed steps of the sequence being built on the board, and the
  // currently selected source point (-1 = bar, 0..23 = point index).
  let prefix = [];
  let sel = null;

  const wrap = doc.createElement('div');
  wrap.className = 'bg-root';
  const main = doc.createElement('div');
  main.className = 'bg-main';
  wrap.appendChild(main);

  const status = doc.createElement('p');
  status.className = 'bg-status';
  status.setAttribute('role', 'status');
  main.appendChild(status);

  // Board grid: two rows of 12 points. Perspective seat at the bottom so
  // their home board sits on the bottom right.
  const grid = doc.createElement('div');
  grid.className = 'bg-board';
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', 'Backgammon board, 24 points');
  main.appendChild(grid);

  const persp = you === 1 ? 1 : 0;
  const topRow = persp === 0
    ? [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]
    : [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0];
  const bottomRow = persp === 0
    ? [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
    : [23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12];

  const pointEls = new Map();
  const pointStacks = new Map();
  function makePoint(i, top) {
    const el = doc.createElement('button');
    el.type = 'button';
    el.className = 'bg-point' + (top ? ' bg-top' : '');
    el.setAttribute('data-point', String(i));
    el.setAttribute('aria-label', `Point ${i + 1}`);
    const tri = doc.createElement('span');
    tri.className = 'bg-tri';
    tri.setAttribute('aria-hidden', 'true');
    el.appendChild(tri);
    const stack = doc.createElement('span');
    stack.className = 'bg-stack';
    el.appendChild(stack);
    const label = doc.createElement('span');
    label.className = 'bg-ptlabel';
    label.textContent = pointLabel(i);
    el.appendChild(label);
    el.addEventListener('click', () => onPointClick(i));
    pointEls.set(i, el);
    pointStacks.set(i, stack);
    return el;
  }
  for (const i of topRow) grid.appendChild(makePoint(i, true));
  for (const i of bottomRow) grid.appendChild(makePoint(i, false));

  const side = doc.createElement('div');
  side.className = 'bg-side';
  wrap.appendChild(side);

  const hint = doc.createElement('p');
  hint.className = 'bg-hint';
  hint.setAttribute('aria-live', 'polite');
  side.appendChild(hint);

  // Trays: bar and borne-off checkers.
  const trayPanel = doc.createElement('div');
  trayPanel.className = 'bg-panel';
  const trayTitle = doc.createElement('h3');
  trayTitle.textContent = 'Bar and borne off';
  trayPanel.appendChild(trayTitle);
  const trayRows = [];
  for (let s = 0; s < 2; s++) {
    const row = doc.createElement('div');
    row.className = 'bg-tray';
    const nameEl = doc.createElement('strong');
    nameEl.textContent = `${names[s]}: `;
    const textEl = doc.createElement('span');
    row.appendChild(nameEl);
    row.appendChild(textEl);
    trayPanel.appendChild(row);
    trayRows.push(textEl);
  }
  side.appendChild(trayPanel);

  // Action buttons.
  const actions = doc.createElement('div');
  actions.className = 'bg-actions';
  side.appendChild(actions);
  const rollBtn = doc.createElement('button');
  rollBtn.type = 'button';
  rollBtn.className = 'bg-roll';
  rollBtn.textContent = 'Roll dice';
  rollBtn.hidden = true;
  rollBtn.addEventListener('click', () => send({ type: 'roll' }));
  actions.appendChild(rollBtn);

  const playBtn = doc.createElement('button');
  playBtn.type = 'button';
  playBtn.textContent = 'Play move';
  playBtn.hidden = true;
  playBtn.addEventListener('click', () => {
    const mv = list.find(
      (m) => m.type === 'move' && JSON.stringify(m.steps) === JSON.stringify(prefix),
    );
    if (mv) {
      prefix = [];
      send(mv);
    }
  });
  actions.appendChild(playBtn);

  const undoBtn = doc.createElement('button');
  undoBtn.type = 'button';
  undoBtn.textContent = 'Undo step';
  undoBtn.hidden = true;
  undoBtn.addEventListener('click', () => {
    if (prefix.length > 0) prefix = prefix.slice(0, -1);
    sel = null;
    refresh();
  });
  actions.appendChild(undoBtn);

  const passBtn = doc.createElement('button');
  passBtn.type = 'button';
  passBtn.textContent = 'Pass turn';
  passBtn.hidden = true;
  passBtn.addEventListener('click', () => send({ type: 'pass' }));
  actions.appendChild(passBtn);

  // Full move list as an accessible alternative to board clicking.
  const movesPanel = doc.createElement('div');
  movesPanel.className = 'bg-panel';
  const movesTitle = doc.createElement('h3');
  movesTitle.textContent = 'Legal moves';
  movesPanel.appendChild(movesTitle);
  const movesBox = doc.createElement('div');
  movesBox.className = 'bg-moves';
  movesPanel.appendChild(movesBox);
  side.appendChild(movesPanel);

  const legend = doc.createElement('p');
  legend.className = 'bg-legend';
  legend.textContent =
    'Tap one of your checkers (or the bar), then a highlighted destination, ' +
    'and press Play move. Both dice must be used when possible; hit checkers ' +
    'must re-enter first.';
  side.appendChild(legend);

  // Legal moves whose steps begin with the committed `prefix`.
  function matchingMoves() {
    const out = [];
    for (const m of list) {
      if (m.type !== 'move') continue;
      if (prefix.length > m.steps.length) continue;
      if (JSON.stringify(m.steps.slice(0, prefix.length)) === JSON.stringify(prefix)) out.push(m);
    }
    return out;
  }

  // Sources the player may click next (the `from` of the next step).
  function selectableSources() {
    const set = new Set();
    for (const m of matchingMoves()) {
      if (prefix.length < m.steps.length) set.add(m.steps[prefix.length].from);
    }
    return set;
  }

  // Legal destinations from a source, given the committed prefix.
  function destsFor(from) {
    const map = new Map(); // to -> step
    for (const m of matchingMoves()) {
      if (prefix.length >= m.steps.length) continue;
      const step = m.steps[prefix.length];
      if (step.from !== from) continue;
      if (!map.has(step.to)) map.set(step.to, step);
    }
    return map;
  }

  function onPointClick(i) {
    if (!interactive) return;
    if (sel !== null) {
      const dests = destsFor(sel);
      if (dests.has(i)) {
        // Commit one step and clear the selection.
        prefix = prefix.concat([{ from: sel, to: i }]);
        sel = null;
        refresh();
        return;
      }
    }
    const sources = selectableSources();
    if (sources.has(i)) {
      sel = sel === i ? null : i;
      refresh();
    }
  }

  function setClass(el, cls, on) {
    const parts = (el.className || '').split(/\s+/).filter(Boolean);
    const idx = parts.indexOf(cls);
    if (on && idx === -1) parts.push(cls);
    if (!on && idx !== -1) parts.splice(idx, 1);
    el.className = parts.join(' ');
  }

  function refresh() {
    // Status line.
    const diceText = dice ? ` — dice ${dice[0]} and ${dice[1]}` : '';
    status.textContent =
      `Move ${v.turnNo || 1}: ${names[turn]} to play${diceText}` +
      (you === null ? ' (spectating)' : you === turn ? ' — your turn' : '');
    // Trays.
    for (let s = 0; s < 2; s++) {
      trayRows[s].textContent =
        `${bar[s]} on bar, ${off[s]} borne off, pip count ${Array.isArray(v.pips) ? v.pips[s] : '?'}`;
    }
    // Points.
    const sources = interactive ? selectableSources() : new Set();
    const dests = interactive && sel !== null ? destsFor(sel) : new Map();
    const lastTo = prefix.length > 0 ? prefix[prefix.length - 1].to : null;
    for (let i = 0; i < 24; i++) {
      const el = pointEls.get(i);
      const stackEl = pointStacks.get(i);
      const count = board[i];
      stackEl.textContent = '';
      if (count !== 0) {
        const seat = seatOf(count);
        const n = Math.abs(count);
        const shown = Math.min(n, 5);
        for (let k = 0; k < shown; k++) {
          const c = doc.createElement('span');
          c.className = `bg-checker bg-c${seat}`;
          c.setAttribute('aria-hidden', 'true');
          stackEl.appendChild(c);
        }
        if (n > shown) {
          const badge = doc.createElement('span');
          badge.className = 'bg-count';
          badge.textContent = String(n);
          stackEl.appendChild(badge);
        }
        el.setAttribute('aria-label', `Point ${i + 1}: ${n} ${names[seat]}`);
      } else {
        el.setAttribute('aria-label', `Point ${i + 1}: empty`);
      }
      setClass(el, 'bg-active', sources.has(i));
      setClass(el, 'bg-sel', sel === i || lastTo === i);
      setClass(el, 'bg-dest', dests.has(i));
    }
    // Buttons.
    const hasRoll = interactive && list.some((m) => m.type === 'roll');
    rollBtn.hidden = !hasRoll;
    const hasPass = interactive && list.some((m) => m.type === 'pass');
    passBtn.hidden = !hasPass;
    const canPlay =
      interactive &&
      prefix.length > 0 &&
      list.some((m) => m.type === 'move' && JSON.stringify(m.steps) === JSON.stringify(prefix));
    playBtn.hidden = !interactive;
    playBtn.disabled = !canPlay;
    undoBtn.hidden = !(interactive && (prefix.length > 0 || sel !== null));
    // Hint.
    if (!interactive) {
      hint.textContent = v.over
        ? 'Game over.'
        : you === turn
          ? ''
          : `Waiting for ${names[turn]} to play.`;
    } else if (hasRoll) {
      hint.textContent = 'Press Roll dice to start the turn.';
    } else if (hasPass) {
      hint.textContent = 'No legal move with this roll — you must pass.';
    } else if (sel !== null) {
      hint.textContent = 'Choose a highlighted destination point.';
    } else if (prefix.length === 0) {
      hint.textContent = 'Select one of your checkers to move.';
    } else {
      hint.textContent = canPlay
        ? 'Complete sequence — press Play move.'
        : 'Keep moving or Undo step.';
    }
  }

  // Populate the accessible move list.
  if (interactive) {
    for (const m of list) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = moveLabel(v, m);
      btn.addEventListener('click', () => send(m));
      movesBox.appendChild(btn);
    }
  }

  root.appendChild(wrap);
  refresh();
}
