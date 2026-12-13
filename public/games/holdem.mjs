// holdem — No-Limit Texas Hold'em tournament for 2-6 seats.
// Original implementation for Table Sixteen. Fictional chips only.
//
// Rules (inline summary):
// - Each seat starts with 1000 chips. Blinds are 10/20 and rotate.
// - Streets: preflop, flop (3), turn (1), river (1). No-limit betting with
//   minimum-raise rules; short all-in calls do not reopen action.
// - Side pots are built from chip contributions; folded players' dead money
//   stays in the main pot. Split pots give odd chips to the seat nearest
//   the button's left.
// - A seat is eliminated when it loses its whole stack. The tournament ends
//   when one seat remains with chips.
// - Bots only use public information plus their own hole cards.

export const id = 'holdem';
export const name = 'No-Limit Texas Hold\u2019em';
export const min = 2;
export const max = 6;

const START_STACK = 1000;
const SMALL_BLIND = 10;
const BIG_BLIND = 20;
const BETTING_PHASES = new Set(['preflop', 'flop', 'turn', 'river']);
const RANK_CHARS = '23456789TJQKA';
const SUIT_CHARS = 'shdc';

// ---------- cards ----------

// Card encoding: 0..51. rank = (card >> 2) + 2  (2..14), suit = card & 3.
function cardName(card) {
  return RANK_CHARS[(card >> 2)] + SUIT_CHARS[card & 3];
}

function cardRank(card) {
  return (card >> 2) + 2;
}

function fullDeck() {
  const d = [];
  for (let c = 0; c < 52; c++) d.push(c);
  return d;
}

// Deterministic PRNG (mulberry32). The internal word is carried in state.seed
// so apply() stays pure and JSON-serializable.
function makeRng(seed) {
  let a = seed >>> 0;
  return {
    next() {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return { v: ((t ^ (t >>> 14)) >>> 0) / 4294967296, s: a };
    },
    get seed() { return a; },
  };
}

// Fisher-Yates with an explicit seed carrier.
function seededShuffle(list, seed) {
  const rng = makeRng(seed);
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const r = rng.next();
    const j = Math.floor(r.v * (i + 1));
    const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
  }
  return { list: a, seed: rng.seed };
}

// ---------- hand evaluation ----------

function compareScores(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

// Score a 5-card hand. Higher category wins; ties broken lexicographically.
export function evaluate5(cards) {
  const ranks = cards.map(cardRank).sort((a, b) => b - a);
  const flush = cards.every((c) => (c & 3) === (cards[0] & 3));
  const counts = new Map();
  for (const r of ranks) counts.set(r, (counts.get(r) || 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const uniq = [...new Set(ranks)].sort((a, b) => b - a);
  let straightHigh = 0;
  if (uniq.length >= 5) {
    for (let i = 0; i + 5 <= uniq.length; i++) {
      let ok = true;
      for (let j = 1; j < 5; j++) if (uniq[i] - uniq[i + j] !== j) { ok = false; break; }
      if (ok) { straightHigh = uniq[i]; break; }
    }
  }
  if (!straightHigh && uniq.includes(14) && uniq.includes(5) && uniq.includes(4) &&
      uniq.includes(3) && uniq.includes(2)) straightHigh = 5;

  const kick = (skip, n) => ranks.filter((r) => !skip.includes(r)).slice(0, n);

  if (flush && straightHigh) return [8, straightHigh];
  if (groups[0][1] === 4) {
    const q = groups[0][0];
    return [7, q, ...kick([q], 1)];
  }
  if (groups[0][1] === 3 && groups[1] && groups[1][1] >= 2) {
    return [6, groups[0][0], groups[1][0]];
  }
  if (flush) return [5, ...ranks];
  if (straightHigh) return [4, straightHigh];
  if (groups[0][1] === 3) {
    const t = groups[0][0];
    return [3, t, ...kick([t], 2)];
  }
  if (groups[0][1] === 2 && groups[1] && groups[1][1] === 2) {
    const hi = Math.max(groups[0][0], groups[1][0]);
    const lo = Math.min(groups[0][0], groups[1][0]);
    return [2, hi, lo, ...kick([hi, lo], 1)];
  }
  if (groups[0][1] === 2) {
    const p = groups[0][0];
    return [1, p, ...kick([p], 3)];
  }
  return [0, ...ranks];
}

const COMB5 = (() => {
  const out = [];
  for (let a = 0; a < 3; a++) for (let b = a + 1; b < 4; b++)
    for (let c = b + 1; c < 5; c++) for (let d = c + 1; d < 6; d++)
      for (let e = d + 1; e < 7; e++) out.push([a, b, c, d, e]);
  return out;
})();

// Best 5-of-7 score.
export function evaluate7(cards) {
  let best = null;
  for (const combo of COMB5) {
    const s = evaluate5(combo.map((i) => cards[i]));
    if (!best || compareScores(s, best) > 0) best = s;
  }
  return best;
}

const CATEGORY_NAMES = ['high card', 'pair', 'two pair', 'three of a kind',
  'straight', 'flush', 'full house', 'four of a kind', 'straight flush'];

function describeScore(score) {
  return CATEGORY_NAMES[score[0]] || 'hand';
}

// ---------- state helpers ----------

function clone(state) {
  return structuredClone(state);
}

function aliveSeats(state) {
  return state.players.filter((p) => p.stack > 0).map((p) => p.seat);
}

function nextSeat(state, from) {
  for (let i = 1; i <= state.n; i++) {
    const s = (from + i) % state.n;
    if (state.players[s].stack > 0) return s;
  }
  return from;
}

// First seat still needing to act, scanning clockwise from `from`.
function nextPending(state, from) {
  for (let i = 1; i <= state.n; i++) {
    const s = (from + i) % state.n;
    if (state.pending.includes(s)) return s;
  }
  return -1;
}

function totalPot(state) {
  return state.players.reduce((sum, p) => sum + p.total, 0);
}

function activeContenders(state) {
  return state.players.filter((p) => p.inHand && !p.folded);
}

function pushLog(state, text) {
  state.log.push(text);
  if (state.log.length > 60) state.log.splice(0, state.log.length - 60);
}

function seatTag(state, seat) {
  return 'Seat ' + seat;
}

// ---------- hand lifecycle ----------

function dealHand(state) {
  const survivors = aliveSeats(state);
  if (survivors.length < 2) {
    state.phase = 'finished';
    state.turn = survivors.length === 1 ? survivors[0] : 0;
    return state;
  }
  state.handNo += 1;
  state.button = nextSeat(state, state.button);
  const button = state.button;
  // Small blind is the next alive seat, big blind the one after. Heads-up the
  // button posts the small blind and the opponent the big blind.
  let sb, bb;
  if (survivors.length === 2) {
    sb = button;
    bb = nextSeat(state, button);
  } else {
    sb = nextSeat(state, button);
    bb = nextSeat(state, sb);
  }

  const sh = seededShuffle(fullDeck(), state.seed);
  state.seed = sh.seed;
  const deck = sh.list;

  for (const p of state.players) {
    p.inHand = p.stack > 0;
    p.folded = !p.inHand;
    p.allIn = false;
    p.committed = 0;
    p.total = 0;
    p.hole = [];
  }
  state.board = [];
  let d = 0;
  for (let round = 0; round < 2; round++) {
    let s = button;
    do {
      if (state.players[s].inHand) state.players[s].hole = [deck[d++], deck[d++]];
      s = (s + 1) % state.n;
    } while (s !== button);
  }
  // Heads-up: dealing order above puts hole cards on both seats fine.

  const post = (seat, amount) => {
    const p = state.players[seat];
    const pay = Math.min(amount, p.stack);
    p.stack -= pay;
    p.committed += pay;
    p.total += pay;
    if (p.stack === 0) p.allIn = true;
    pushLog(state, seatTag(state, seat) + ' posts ' + pay);
  };
  post(sb, SMALL_BLIND);
  post(bb, BIG_BLIND);

  state.phase = 'preflop';
  state.streetBet = Math.max(state.players[sb].committed, state.players[bb].committed);
  state.minRaise = BIG_BLIND;
  state.pending = state.players.filter((p) => p.inHand && !p.folded && !p.allIn)
    .map((p) => p.seat);
  // Heads-up preflop the button (SB) acts first; otherwise UTG (left of BB).
  const prefFirst = survivors.length === 2 ? button : (bb + 1) % state.n;
  state.turn = nextPending(state, prefFirst - 1);
  if (state.turn === -1) return endStreet(state);
  pushLog(state, 'Hand ' + state.handNo + ' — board empty');
  return state;
}

function awardTo(state, seat, amount) {
  state.players[seat].stack += amount;
}

function buildSidePots(state) {
  // Contenders: still in the hand at showdown. Levels: their contribution totals.
  const contenders = activeContenders(state).filter((p) => p.total > 0);
  const levels = [...new Set(contenders.map((p) => p.total))].sort((a, b) => a - b);
  const pots = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    const eligible = [];
    for (const p of state.players) {
      if (p.total <= 0) continue;
      amount += Math.min(p.total, level) - Math.min(p.total, prev);
      if (p.inHand && !p.folded && (p.total >= level || level === levels[0])) {
      eligible.push(p.seat);
    }
    }
    if (amount > 0) pots.push({ amount, eligible });
    prev = level;
  }
  // Dead money beyond the highest contender level (e.g. an excess fold-in or a
  // folded player's extra chips) stays in the main pot.
  const awarded = pots.reduce((s, p) => s + p.amount, 0);
  const committedAll = state.players.reduce((s, p) => s + p.total, 0);
  if (committedAll > awarded && pots.length > 0) {
    pots[0].amount += committedAll - awarded;
  } else if (pots.length === 0) {
    pots.push({ amount: committedAll, eligible: activeContenders(state).map((p) => p.seat) });
  }
  return pots;
}

// Split odd chips starting from the seat left of the button.
function orderFromButton(state) {
  const order = [];
  for (let i = 1; i <= state.n; i++) order.push((state.button + i) % state.n);
  return order;
}

function showdown(state) {
  const pots = buildSidePots(state);
  const scores = new Map();
  for (const p of activeContenders(state)) {
    scores.set(p.seat, evaluate7([...p.hole, ...state.board]));
  }
  const order = orderFromButton(state);
  const payouts = new Map(); // seat -> chips won
  for (const pot of pots) {
    const elig = pot.eligible.filter((s) => scores.has(s));
    if (elig.length === 0) continue;
    let best = null;
    for (const s of elig) {
      if (!best || compareScores(scores.get(s), scores.get(best)) > 0) best = s;
    }
    const winners = elig.filter((s) => compareScores(scores.get(s), scores.get(best)) === 0);
    winners.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const share = Math.floor(pot.amount / winners.length);
    let rem = pot.amount - share * winners.length;
    for (const w of winners) {
      let amt = share;
      if (rem > 0) { amt += 1; rem -= 1; }
      payouts.set(w, (payouts.get(w) || 0) + amt);
    }
  }
  const names = [];
  for (const [seat, amt] of payouts) {
    awardTo(state, seat, amt);
    names.push(seatTag(state, seat) + ' wins ' + amt + ' (' + describeScore(scores.get(seat)) + ')');
  }
  pushLog(state, 'Showdown — ' + state.board.map(cardName).join(' '));
  for (const n of names) pushLog(state, n);
  endHand(state, {
    winners: [...payouts.keys()].sort((a, b) => a - b),
    amounts: Object.fromEntries(payouts),
    summary: names.join('; ') || 'No contest',
  });
  return state;
}

function endHand(state, lastResult) {
  state.lastResult = lastResult;
  // Never reveal hole cards in the public log: private hands stay private.
  for (const p of state.players) {
    p.inHand = false;
    p.committed = 0;
    p.total = 0; // pot already awarded; keep chip accounting exact
  }
  const survivors = aliveSeats(state);
  for (const p of state.players) p.hole = [];
  if (survivors.length < 2) {
    state.phase = 'finished';
    state.turn = survivors.length === 1 ? survivors[0] : 0;
    pushLog(state, survivors.length === 1
      ? seatTag(state, survivors[0]) + ' wins the tournament!'
      : 'Tournament over.');
    return state;
  }
  return dealHand(state); // next hand starts immediately
}

function awardFoldOut(state, lastSeat) {
  const amount = totalPot(state);
  awardTo(state, lastSeat, amount);
  pushLog(state, seatTag(state, lastSeat) + ' wins ' + amount + ' — everyone else folded');
  endHand(state, {
    winners: [lastSeat],
    summary: seatTag(state, lastSeat) + ' wins ' + amount + ' uncontested',
  });
  return state;
}

// Deal remaining streets when no betting is possible (all-in etc.).
function runOut(state) {
  const streets = { preflop: 'flop', flop: 'turn', turn: 'river' };
  const counts = { flop: 3, turn: 1, river: 1 };
  let phase = state.phase;
  while (phase !== 'river') {
    const next = streets[phase];
    const sh = seededShuffle(fullDeck().filter((c) => !state.board.includes(c)), state.seed);
    // deterministic: shuffle the remaining deck
    state.seed = sh.seed;
    for (let i = 0; i < counts[next]; i++) state.board.push(sh.list[i]);
    pushLog(state, (next === 'flop' ? 'Flop' : next === 'turn' ? 'Turn' : 'River') + ': ' +
      state.board.slice(-counts[next]).map(cardName).join(' '));
    phase = next;
  }
  showdown(state);
  return state;
}

function endStreet(state) {
  const contenders = activeContenders(state);
  if (contenders.length === 1) {
    return awardFoldOut(state, contenders[0].seat);
  }
  if (state.phase === 'river') {
    return showdown(state);
  }
  // Can anyone still act?
  const canAct = state.players.filter((p) => p.inHand && !p.folded && !p.allIn);
  if (canAct.length < 2) {
    return runOut(state);
  }
  const next = { preflop: 'flop', flop: 'turn', turn: 'river' }[state.phase];
  const sh = seededShuffle(fullDeck().filter((c) => !state.board.includes(c)), state.seed);
  state.seed = sh.seed;
  const count = next === 'flop' ? 3 : 1;
  for (let i = 0; i < count; i++) state.board.push(sh.list[i]);
  pushLog(state, (next === 'flop' ? 'Flop' : next === 'turn' ? 'Turn' : 'River') + ': ' +
    state.board.slice(-count).map(cardName).join(' '));
  state.phase = next;
  state.streetBet = 0;
  state.minRaise = BIG_BLIND;
  for (const p of state.players) p.committed = 0;
  state.pending = canAct.map((p) => p.seat);
  const first = (state.button + 1) % state.n;
  state.turn = nextPending(state, first - 1);
  if (state.turn === -1) return endStreet(state);
  return state;
}

// ---------- public API ----------

export function create(n, rng = Math.random) {
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error('holdem: seat count must be an integer between ' + min + ' and ' + max);
  }
  const seed = Math.floor(rng() * 4294967296) >>> 0;
  const state = {
    n,
    phase: 'waiting',
    turn: 0,
    handNo: 0,
    button: -1,
    board: [],
    seed,
    smallBlind: SMALL_BLIND,
    bigBlind: BIG_BLIND,
    streetBet: 0,
    minRaise: BIG_BLIND,
    pending: [],
    log: [],
    lastResult: null,
    players: [],
  };
  for (let s = 0; s < n; s++) {
    state.players.push({
      seat: s,
      stack: START_STACK,
      committed: 0,
      total: 0,
      inHand: false,
      folded: false,
      allIn: false,
      hole: [],
    });
  }
  pushLog(state, 'Rules: no-limit Texas hold\u2019em. Blinds ' + SMALL_BLIND + '/' + BIG_BLIND +
    '. Each seat starts with ' + START_STACK + ' chips. Last seat with chips wins.');
  return state;
}

function legalMovesFor(state) {
  const p = state.players[state.turn];
  const moves = [];
  moves.push({ type: 'fold' });
  const callCost = Math.min(state.streetBet - p.committed, p.stack);
  if (callCost === 0) {
    moves.push({ type: 'check' });
  } else {
    moves.push({ type: 'call', amount: callCost });
  }
  const maxTo = p.committed + p.stack;
  if (maxTo > state.streetBet) {
    const minTo = state.streetBet + state.minRaise;
    const candidates = new Set();
    const add = (t) => {
      // All-in is always a legal raise target; other raises snap up to the
      // minimum raise so every candidate is accepted by apply().
      if (t >= maxTo) t = maxTo;
      else if (t < minTo) t = minTo;
      if (t > state.streetBet) candidates.add(t);
    };
    add(Math.min(minTo, maxTo));
    const pot = totalPot(state) + callCost;
    add(state.streetBet + callCost + Math.round(pot * 0.5)); // ~half-pot raise
    add(state.streetBet + callCost + pot);                   // ~pot raise
    add(maxTo);                                              // all-in
    for (const to of [...candidates].sort((a, b) => a - b)) {
      moves.push({ type: 'raise', to });
    }
  }
  return moves;
}

export function legal(state) {
  if (state.phase === 'waiting') return [{ type: 'start' }];
  if (state.phase === 'finished') return [];
  if (!BETTING_PHASES.has(state.phase)) return [];
  return legalMovesFor(state);
}

export function apply(state, move) {
  const s = clone(state);
  if (move === null || typeof move !== 'object' || typeof move.type !== 'string') {
    throw new Error('holdem: invalid move');
  }
  if (s.phase === 'waiting') {
    if (move.type !== 'start') throw new Error('holdem: only start is legal while waiting');
    dealHand(s);
    return s;
  }
  if (s.phase === 'finished') throw new Error('holdem: game is over');
  if (!BETTING_PHASES.has(s.phase)) throw new Error('holdem: no actions right now');

  const seat = s.turn;
  const p = s.players[seat];
  const legalTypes = legalMovesFor(s).map((m) => JSON.stringify(m));

  if (move.type === 'fold') {
    p.folded = true;
    s.pending = s.pending.filter((x) => x !== seat);
    pushLog(s, seatTag(s, seat) + ' folds');
  } else if (move.type === 'check') {
    if (s.streetBet !== p.committed) throw new Error('holdem: cannot check, a bet is facing');
    pushLog(s, seatTag(s, seat) + ' checks');
    s.pending = s.pending.filter((x) => x !== seat);
  } else if (move.type === 'call') {
    const cost = Math.min(s.streetBet - p.committed, p.stack);
    if (cost <= 0) throw new Error('holdem: nothing to call');
    p.stack -= cost;
    p.committed += cost;
    p.total += cost;
    if (p.stack === 0) p.allIn = true;
    pushLog(s, seatTag(s, seat) + ' calls ' + cost);
    s.pending = s.pending.filter((x) => x !== seat);
  } else if (move.type === 'raise') {
    const to = move.to;
    if (!Number.isInteger(to)) throw new Error('holdem: raise amount must be an integer');
    if (to <= s.streetBet) throw new Error('holdem: raise must exceed the current bet');
    const maxTo = p.committed + p.stack;
    if (to > maxTo) throw new Error('holdem: raise exceeds stack');
    const isAllIn = to === maxTo;
    if (!isAllIn && to < s.streetBet + s.minRaise) {
      throw new Error('holdem: raise below the minimum raise');
    }
    const cost = to - p.committed;
    p.stack -= cost;
    p.committed = to;
    p.total += cost;
    if (p.stack === 0) p.allIn = true;
    const raiseSize = to - s.streetBet;
    if (raiseSize >= s.minRaise || s.streetBet === 0) {
      // A full raise (or an opening bet) reopens action.
      s.minRaise = Math.max(s.minRaise, raiseSize);
      s.streetBet = to;
      for (const q of s.players) {
        if (q.inHand && !q.folded && !q.allIn && q.seat !== seat) {
          if (!s.pending.includes(q.seat)) s.pending.push(q.seat);
        }
      }
    } else {
      // Short all-in: bet level rises but action is not reopened.
      s.streetBet = to;
    }
    pushLog(s, seatTag(s, seat) + (p.allIn ? ' is all-in for ' : ' raises to ') + to);
    s.pending = s.pending.filter((x) => x !== seat);
  } else {
    throw new Error('holdem: unknown move type ' + move.type);
  }

  // Hand over?
  if (activeContenders(s).length === 1) {
    return awardFoldOut(s, activeContenders(s)[0].seat);
  }
  // Street over?
  if (s.pending.length === 0) {
    return endStreet(s);
  }
  s.turn = nextPending(s, seat);
  if (s.turn === -1) return endStreet(s);
  return s;
}

export function result(state) {
  if (state.phase !== 'finished') return null;
  const survivors = aliveSeats(state);
  if (survivors.length === 1) {
    return {
      winners: [survivors[0]],
      summary: seatTag(state, survivors[0]) + ' wins the tournament with ' +
        state.players[survivors[0]].stack + ' chips',
    };
  }
  return { winners: [], summary: 'Tournament ended without a winner' };
}

export function view(state, seat) {
  if (!Number.isInteger(seat) || seat < 0 || seat >= state.n) {
    throw new Error('holdem: bad seat for view');
  }
  const me = state.players[seat];
  return {
    id,
    handNo: state.handNo,
    phase: state.phase,
    turn: state.turn,
    board: state.board.map(cardName),
    pot: totalPot(state),
    streetBet: state.streetBet,
    smallBlind: state.smallBlind,
    bigBlind: state.bigBlind,
    button: state.button,
    you: seat,
    myStack: me.stack,
    myHole: me.hole.map(cardName),
    players: state.players.map((p) => ({
      seat: p.seat,
      stack: p.stack,
      committed: p.committed,
      total: p.total,
      inHand: p.inHand,
      folded: p.folded,
      allIn: p.allIn,
      eliminated: p.stack <= 0,
    })),
    log: state.log.slice(-30),
    lastResult: state.lastResult,
  };
}

// ---------- bot ----------

function preflopStrength(hole) {
  const [a, b] = hole.map(cardRank);
  const hi = Math.max(a, b), lo = Math.min(a, b);
  if (a === b) return 0.5 + (hi - 2) / 12 * 0.5; // pair: 0.5..1.0
  let s = (hi - 2) / 12 * 0.35 + (lo - 2) / 12 * 0.15;
  if ((hole[0] & 3) === (hole[1] & 3)) s += 0.08; // suited
  if (hi - lo === 1 || (hi === 14 && lo === 2)) s += 0.05; // connector
  if (hi >= 12) s += 0.08;
  return Math.min(1, s);
}

function postflopStrength(hole, board) {
  const score = evaluate7([...hole, ...board]);
  let s = score[0] / 8;
  // kicker nudge
  s += ((score[1] || 0) / 14) * 0.08;
  // simple draw bonuses
  if (score[0] < 5) {
    const all = [...hole, ...board];
    const suitCount = [0, 0, 0, 0];
    for (const c of all) suitCount[c & 3]++;
    if (suitCount.some((n) => n === 4)) s += 0.12; // flush draw
    const ranks = [...new Set(all.map(cardRank))].sort((x, y) => x - y);
    let run = 1, best = 1;
    for (let i = 1; i < ranks.length; i++) {
      run = ranks[i] === ranks[i - 1] + 1 ? run + 1 : 1;
      best = Math.max(best, run);
    }
    if (best >= 4) s += 0.08; // open-ended-ish straight draw
  }
  return Math.min(1, s);
}

function pickRaise(moves, p, pot, rng) {
  const raises = moves.filter((m) => m.type === 'raise');
  if (raises.length === 0) return null;
  const target = p.committed + Math.round(pot * (0.5 + rng.v * 0.5)) + 1;
  let best = raises[0];
  let bestD = Infinity;
  for (const r of raises) {
    const d = Math.abs(r.to - target);
    if (d < bestD) { bestD = d; best = r; }
  }
  return best;
}

export function bot(state, rng = Math.random) {
  const moves = legal(state);
  if (moves.length === 0) return null;
  if (state.phase === 'waiting') return moves.find((m) => m.type === 'start') || moves[0];
  const p = state.players[state.turn];
  const r = { v: rng(), s: 0 };
  if (moves.length === 1) return moves[0];

  const strength = state.phase === 'preflop'
    ? preflopStrength(p.hole)
    : postflopStrength(p.hole, state.board);
  const pot = totalPot(state);
  const callCost = state.streetBet - p.committed;
  const ratio = pot + callCost > 0 ? callCost / (pot + callCost) : 0;

  // Value / bluff thresholds jittered by rng; ties break deterministically.
  const valueBar = 0.55 + r.v * 0.15;
  const bluffBar = 0.85 + r.v * 0.1;

  if (callCost === 0) {
    if (strength >= valueBar && r.v < 0.8) {
      const raise = pickRaise(moves, p, pot, r);
      if (raise) return raise;
    }
    if (strength < 0.3 && r.v < 0.25) {
      const raise = pickRaise(moves, p, pot, r);
      if (raise) return raise; // occasional bluff
    }
    return moves.find((m) => m.type === 'check') || moves[0];
  }

  if (strength >= 0.8 && r.v < 0.85) {
    const raise = pickRaise(moves, p, pot, r);
    if (raise) return raise;
    return moves.find((m) => m.type === 'call') || moves[0];
  }
  if (strength >= ratio + 0.12) {
    // Sometimes raise strong-but-not-monster hands.
    if (strength >= valueBar && r.v < 0.5) {
      const raise = pickRaise(moves, p, pot, r);
      if (raise) return raise;
    }
    return moves.find((m) => m.type === 'call') || moves[0];
  }
  if (strength < ratio - 0.05 || strength < 0.2) {
    return moves.find((m) => m.type === 'fold') || moves[0];
  }
  return moves.find((m) => m.type === 'call') || moves[0];
}

// ---------- render ----------

const STYLE = `
.hm-root{font-family:system-ui,sans-serif;color:#e8e4da;background:#1d2320;padding:12px;border-radius:10px;max-width:720px;margin:0 auto}
.hm-root *{box-sizing:border-box}
.hm-board{display:flex;gap:6px;flex-wrap:wrap;min-height:44px;margin:8px 0}
.hm-card{display:inline-flex;align-items:center;justify-content:center;min-width:34px;height:44px;padding:0 6px;border-radius:6px;background:#f6f2e7;color:#1a1a1a;font-weight:700;font-size:18px;border:1px solid #b9b2a0}
.hm-card.hm-red{color:#b02a2a}
.hm-hole .hm-card{min-width:40px;height:52px;font-size:21px}
.hm-pot{font-weight:600;margin:6px 0}
.hm-players{display:grid;gap:6px;margin:8px 0}
.hm-player{display:flex;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:6px;background:#28302b;border:1px solid #3a443d}
.hm-player.hm-turn{border-color:#e0b64f;box-shadow:0 0 0 1px #e0b64f}
.hm-player.hm-folded{opacity:.5}
.hm-tag{font-size:12px;color:#aab5ac}
.hm-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.hm-btn{flex:1 1 auto;min-width:88px;min-height:44px;padding:8px 12px;border-radius:8px;border:1px solid #566158;background:#37413b;color:#f0ede4;font-size:15px;cursor:pointer}
.hm-btn:hover{background:#43504a}
.hm-btn:focus-visible{outline:2px solid #e0b64f;outline-offset:2px}
.hm-btn:disabled{opacity:.5;cursor:default}
.hm-log{margin-top:10px;padding:8px;background:#171c19;border-radius:6px;font-size:13px;max-height:140px;overflow-y:auto}
.hm-result{margin-top:8px;padding:8px;border-radius:6px;background:#3a3222;border:1px solid #e0b64f}
.hm-section-title{font-size:13px;color:#aab5ac;margin:10px 0 2px}
`;

function el(doc, tag, className, text) {
  const e = doc.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function cardEl(doc, nameStr) {
  const red = nameStr.endsWith('h') || nameStr.endsWith('d');
  return el(doc, 'span', 'hm-card' + (red ? ' hm-red' : ''), nameStr);
}

export function render(root, viewState, moves, send) {
  const doc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc) throw new Error('holdem: render requires a DOM');
  root.textContent = '';
  // One namespaced style block per document.
  if (doc.querySelector && !doc.querySelector('style[data-hm-style]')) {
    const st = doc.createElement('style');
    st.setAttribute('data-hm-style', 'holdem');
    st.textContent = STYLE;
    if (doc.head) doc.head.appendChild(st);
  }
  const wrap = el(doc, 'div', 'hm-root');

  wrap.appendChild(el(doc, 'div', 'hm-pot',
    'Hand ' + (viewState.handNo || 0) + ' · pot ' + viewState.pot +
    (viewState.streetBet ? ' · bet to call ' + viewState.streetBet : '')));

  const board = el(doc, 'div', 'hm-board');
  board.setAttribute('aria-label', 'community board');
  if (viewState.board.length === 0) {
    board.appendChild(el(doc, 'span', 'hm-tag', 'no cards yet'));
  }
  for (const c of viewState.board) board.appendChild(cardEl(doc, c));
  wrap.appendChild(board);

  const players = el(doc, 'div', 'hm-players');
  players.setAttribute('aria-label', 'players');
  for (const p of viewState.players) {
    const row = el(doc, 'div',
      'hm-player' + (p.seat === viewState.turn && viewState.phase !== 'finished' ? ' hm-turn' : '') +
      (p.folded && p.inHand ? ' hm-folded' : ''));
    const left = el(doc, 'div');
    left.appendChild(el(doc, 'strong', null,
      (p.seat === viewState.you ? 'You (seat ' + p.seat + ')' : 'Seat ' + p.seat)));
    const tag = el(doc, 'div', 'hm-tag');
    const tags = [];
    if (!p.inHand && p.stack <= 0) tags.push('eliminated');
    else if (p.folded) tags.push('folded');
    else if (p.allIn) tags.push('all-in');
    else if (p.seat === viewState.turn) tags.push('to act');
    if (tags.length) tag.textContent = tags.join(', ');
    left.appendChild(tag);
    const right = el(doc, 'div', null, p.stack + ' chips' + (p.committed ? ' · in: ' + p.committed : ''));
    row.appendChild(left);
    row.appendChild(right);
    players.appendChild(row);
  }
  wrap.appendChild(players);

  if (viewState.myHole && viewState.myHole.length) {
    const hole = el(doc, 'div', 'hm-hole');
    hole.setAttribute('aria-label', 'your hand');
    for (const c of viewState.myHole) hole.appendChild(cardEl(doc, c));
    wrap.appendChild(el(doc, 'div', 'hm-section-title', 'Your hand'));
    wrap.appendChild(hole);
  }

  if (viewState.lastResult) {
    wrap.appendChild(el(doc, 'div', 'hm-result', String(viewState.lastResult.summary || '')));
  }

  const actions = el(doc, 'div', 'hm-actions');
  actions.setAttribute('role', 'group');
  actions.setAttribute('aria-label', 'available actions');
  if (!moves || moves.length === 0) {
    actions.appendChild(el(doc, 'span', 'hm-tag',
      viewState.phase === 'finished' ? 'Game over' : 'Waiting — you cannot act this hand'));
  }
  for (const m of moves || []) {
    const b = el(doc, 'button', 'hm-btn');
    b.type = 'button';
    let label;
    if (m.type === 'start') label = 'Start hand';
    else if (m.type === 'fold') label = 'Fold';
    else if (m.type === 'check') label = 'Check';
    else if (m.type === 'call') label = 'Call ' + (m.amount !== undefined ? m.amount : '');
    else if (m.type === 'raise') label = m.to === undefined ? 'Raise' : 'Raise to ' + m.to;
    b.textContent = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', () => send(m));
    actions.appendChild(b);
  }
  wrap.appendChild(actions);

  const log = el(doc, 'div', 'hm-log');
  log.setAttribute('aria-label', 'game log');
  for (const line of viewState.log.slice(-12)) {
    log.appendChild(el(doc, 'div', null, line));
  }
  wrap.appendChild(log);

  root.appendChild(wrap);
}