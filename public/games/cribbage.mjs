// Cribbage — original implementation for Table Sixteen.
// Two-player cribbage to 121: deal, discard to cribs, cut the starter,
// pegging to 31, then show hands and score cribs. First to 121 wins.
//
// Contract exports: id, name, min, max, create, legal, apply, result,
// view, bot, render. Cards are JSON: {rank:1..13, suit:0..3} (0=♠ 1=♥ 2=♦ 3=♣).
// Peg values: A=1, 2..9 face value, 10/J/Q/K=10.
//
// Design notes:
// - apply() is pure: it never mutates the input state and never calls
//   Math.random. New-round reshuffles use a small PRNG seeded from a hash of
//   the current state, so replays are deterministic.
// - Private data (both hands, residual deck) lives in state but is only
//   exposed through view(), which hides the opponent hand and crib.

export const id = 'cribbage';
export const name = 'Cribbage';
export const min = 2;
export const max = 2;

export const TARGET = 121;

const SUITS = ['♠', '♥', '♦', '♣'];
const RANK_LABELS = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const PHASES = ['discard', 'cut', 'peg', 'show', 'gameOver'];

const cardLabel = (c) => RANK_LABELS[c.rank] + SUITS[c.suit];
const pegValue = (c) => (c.rank === 1 ? 1 : c.rank >= 10 ? 10 : c.rank);
const other = (seat) => (seat === 0 ? 1 : 0);

function shuffledDeck(rng) {
  const deck = [];
  for (let s = 0; s < 4; s++) for (let r = 1; r <= 13; r++) deck.push({ rank: r, suit: s });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// Deterministic PRNG (mulberry32) seeded from state, used for reshuffles in
// apply() so that apply stays a pure function of (state, move).
function stateRng(state) {
  let h = 2166136261;
  const s = JSON.stringify([
    state.round, state.dealer, state.scores,
    state.hands[0].map((c) => c.rank * 4 + c.suit),
    state.hands[1].map((c) => c.rank * 4 + c.suit),
  ]);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- scoring

// Points for every subset of cards summing to exactly 15 (2 points each).
function fifteens(cards) {
  const n = cards.length;
  let combos = 0;
  for (let mask = 1; mask < (1 << n); mask++) {
    let sum = 0;
    for (let i = 0; i < n; i++) if (mask & (1 << i)) sum += pegValue(cards[i]);
    if (sum === 15) combos++;
  }
  return combos * 2;
}

// Pair points: 2 for a pair, 6 for triple royal, 12 for quadruple royal.
function pairScore(cards) {
  const byRank = new Map();
  for (const c of cards) byRank.set(c.rank, (byRank.get(c.rank) || 0) + 1);
  let pts = 0;
  for (const n of byRank.values()) {
    if (n >= 2) pts += 2 * ((n * (n - 1)) / 2); // C(n,2)*2 → 2/6/12
  }
  return pts;
}

// Longest run of consecutive distinct ranks; ace counts low or high.
function bestRun(cards) {
  const ranks = new Set(cards.map((c) => c.rank));
  const measure = (set) => {
    let best = 0;
    for (const r of set) {
      let lo = r;
      let hi = r;
      while (set.has(lo - 1)) lo--;
      while (set.has(hi + 1)) hi++;
      best = Math.max(best, hi - lo + 1);
    }
    return best;
  };
  const low = measure(ranks); // ace as 1
  const highSet = new Set([...ranks].map((r) => (r === 1 ? 14 : r)));
  return Math.max(low, measure(highSet));
}

// Full "show"-style score: fifteens, pairs, runs, optional knob.
function handScore(cards, knobHolderHasJack) {
  let pts = 0;
  const parts = [];
  const f = fifteens(cards);
  if (f) { pts += f; parts.push(`fifteens +${f}`); }
  const p = pairScore(cards);
  if (p) { pts += p; parts.push(`pairs +${p}`); }
  const run = bestRun(cards);
  if (run >= 3) { pts += run; parts.push(`run of ${run} +${run}`); }
  if (knobHolderHasJack) { pts += 1; parts.push('his knob +1'); }
  return { pts, parts };
}

// ---------------------------------------------------------------- state

export function create(n, rng = Math.random) {
  if (n !== 2) throw new Error('cribbage needs exactly 2 players');
  const deck = shuffledDeck(rng);
  const dealer = rng() < 0.5 ? 0 : 1;
  return {
    turn: other(dealer), // non-dealer discards first
    phase: 'discard',
    round: 1,
    dealer,
    deck: deck.slice(12), // 40-card residual; first card becomes the starter
    hands: [deck.slice(0, 6), deck.slice(6, 12)],
    discards: [[], []],
    crib: [],
    starterCard: null,
    peg: null,
    scores: [0, 0],
    showStep: 0, // 0 dealer hand, 1 opponent hand, 2 dealer crib, 3 opponent crib
    cribRevealed: false,
    log: [`Round 1. Seat ${other(dealer)} discards first.`],
    winner: null,
  };
}

const clone = (state) => JSON.parse(JSON.stringify(state));

// Seat that must discard now: non-dealer for the first two, dealer for last two.
function discardingSeat(state) {
  const done = state.discards[0].length + state.discards[1].length;
  return done < 2 ? other(state.dealer) : state.dealer;
}

function removeCard(hand, index) {
  return { card: hand[index], hand: hand.filter((_, i) => i !== index) };
}

function newRound(state) {
  const rng = stateRng(state);
  const deck = shuffledDeck(rng);
  state.round += 1;
  state.dealer = other(state.dealer);
  state.hands = [deck.slice(0, 6), deck.slice(6, 12)];
  state.deck = deck.slice(12);
  state.discards = [[], []];
  state.crib = [];
  state.starterCard = null;
  state.cribRevealed = false;
  state.showStep = 0;
  state.peg = null;
  state.winner = null;
  state.phase = 'discard';
  state.turn = other(state.dealer);
  state.log.push(`Round ${state.round}. Seat ${state.dealer} deals.`);
}

function finishRound(state) {
  const [a, b] = state.scores;
  state.cribRevealed = true;
  state.log.push(`Round ${state.round} scored. Seat 0: ${a}, Seat 1: ${b}.`);
  if (a >= TARGET || b >= TARGET) {
    state.phase = 'gameOver';
    state.turn = -1;
    if (a >= TARGET && b >= TARGET && a === b) state.winner = [];
    else if (a >= TARGET && (b < TARGET || a > b)) state.winner = [0];
    else state.winner = [1];
    return;
  }
  newRound(state);
}

// Points earned by playing `card` right now (called before the card is added
// to peg.played but after peg.total is still the pre-play total).
function pegPlayPoints(state, seat, card) {
  const pts = [];
  const peg = state.peg;
  const before = peg.total;
  const after = before + pegValue(card);

  if (after === 31) pts.push({ seat, kind: 'thirty-one', value: 2, text: `Seat ${seat} goes 31 +2` });

  // Fifteens: subsets including the new card, drawn from played cards + starter.
  const pool = (state.starterCard ? [state.starterCard] : []).concat(peg.played.map((p) => p.card), [card]);
  const n = pool.length;
  let f15 = 0;
  for (let mask = 1; mask < (1 << n); mask++) {
    if (!(mask & (1 << (n - 1)))) continue; // must include the new card
    let sum = 0;
    for (let i = 0; i < n; i++) if (mask & (1 << i)) sum += pegValue(pool[i]);
    if (sum === 15) f15++;
  }
  if (f15 > 0) pts.push({ seat, kind: 'fifteen', value: f15 * 2, text: `Seat ${seat} fifteens +${f15 * 2}` });

  // Pairs: consecutive same-rank played cards ending with this card.
  const seq = peg.played.map((p) => p.card);
  let run = 1;
  for (let i = seq.length - 1; i >= 0; i--) {
    if (seq[i].rank === card.rank) run++;
    else break;
  }
  if (run === 2) pts.push({ seat, kind: 'pair', value: 2, text: `Seat ${seat} pair +2` });
  else if (run === 3) pts.push({ seat, kind: 'pair', value: 6, text: `Seat ${seat} pair royal +6` });
  else if (run >= 4) pts.push({ seat, kind: 'pair', value: 12, text: `Seat ${seat} double pair royal +12` });

  // Runs: award the growth of the maximal consecutive-rank run containing the
  // new card over what the surrounding played ranks already scored.
  const newLen = runLengthWith(state, card);
  const oldPts = neighborRunPoints(state, card);
  const newPts = newLen >= 3 ? newLen : 0;
  const gain = newPts - oldPts;
  if (gain > 0) pts.push({ seat, kind: 'run', value: gain, text: `Seat ${seat} run of ${newLen} +${gain}` });

  return pts;
}

function playedRanks(state) {
  return new Set(state.peg.played.map((p) => p.card.rank));
}

function runLengthWith(state, card) {
  const ranks = new Set([...playedRanks(state), card.rank]);
  const measure = (set) => {
    let best = 0;
    for (const r of set) {
      let lo = r;
      let hi = r;
      while (set.has(lo - 1)) lo--;
      while (set.has(hi + 1)) hi++;
      best = Math.max(best, hi - lo + 1);
    }
    return best;
  };
  const low = measure(ranks);
  const highSet = new Set([...ranks].map((r) => (r === 1 ? 14 : r)));
  return Math.max(low, measure(highSet));
}

// Points already earned by the runs the new card would join (each neighbour
// run scored independently; they are disjoint because the new card's slot is
// the missing link).
function neighborRunPoints(state, card) {
  const ranks = playedRanks(state);
  const interval = (r) => {
    if (!ranks.has(r)) return null;
    let lo = r;
    let hi = r;
    while (ranks.has(lo - 1)) lo--;
    while (ranks.has(hi + 1)) hi++;
    return [lo, hi];
  };
  const neighbors = card.rank === 1 ? [2, 13]
    : card.rank === 13 ? [12, 1]
    : [card.rank - 1, card.rank + 1];
  const uniq = [];
  for (const r of neighbors) {
    const iv = interval(r);
    if (iv && !uniq.some((u) => u[0] === iv[0] && u[1] === iv[1])) uniq.push(iv);
  }
  let pts = 0;
  for (const [lo, hi] of uniq) {
    const len = hi - lo + 1;
    if (len >= 3) pts += len;
  }
  return pts;
}

// ---------------------------------------------------------------- legal

export function legal(state) {
  if (!state || !PHASES.includes(state.phase)) return [];
  const seat = state.turn;
  switch (state.phase) {
    case 'discard':
      return state.hands[seat].map((_, i) => ({ type: 'discard', index: i }));
    case 'cut':
      return [{ type: 'cut' }];
    case 'peg': {
      const total = state.peg.total;
      const moves = [];
      state.hands[seat].forEach((c, i) => {
        if (total + pegValue(c) <= 31) moves.push({ type: 'peg', index: i });
      });
      if (moves.length === 0) moves.push({ type: 'go' });
      return moves;
    }
    case 'show':
      return [{ type: 'show' }];
    default:
      return [];
  }
}

// ---------------------------------------------------------------- apply

export function apply(state, move) {
  if (!state || !PHASES.includes(state.phase)) throw new Error('game is not playable');
  if (typeof move !== 'object' || move === null) throw new Error('invalid move');
  const next = clone(state);
  const seat = state.turn;
  const legalMoves = legal(state);

  if (!['discard', 'peg', 'cut', 'show', 'go'].includes(move.type)) throw new Error('unknown move');
  if (move.type === 'discard' || move.type === 'peg') {
    if (!Number.isInteger(move.index)) throw new Error('invalid index');
    if (!legalMoves.some((m) => m.type === move.type && m.index === move.index)) {
      throw new Error(move.type === 'peg' ? 'illegal card for pegging total' : 'illegal discard');
    }
  } else if (move.type === 'go') {
    if (!legalMoves.some((m) => m.type === 'go')) throw new Error('cannot go, a card is playable');
  } else if (!legalMoves.some((m) => m.type === move.type)) {
    throw new Error('illegal move for this phase');
  }

  switch (state.phase) {
    case 'discard': {
      const { card, hand } = removeCard(state.hands[seat], move.index);
      next.hands[seat] = hand;
      const toCrib = discardingSeat(state) === state.dealer;
      if (toCrib) {
        next.crib = next.crib.concat([card]);
        next.discards[state.dealer] = next.discards[state.dealer].concat([card]);
        next.log.push(`Seat ${seat} discards to the crib.`);
      } else {
        next.discards[other(state.dealer)] = next.discards[other(state.dealer)].concat([card]);
        next.log.push(`Seat ${seat} discards to the light (opponent scores it).`);
      }
      if (next.discards[0].length + next.discards[1].length === 4) {
        next.phase = 'cut';
        next.turn = other(state.dealer);
        next.log.push('Discards complete. The non-dealer cuts for the starter.');
      } else {
        next.turn = discardingSeat(next);
      }
      break;
    }
    case 'cut': {
      next.starterCard = next.deck[0];
      next.deck = next.deck.slice(1);
      const dealer = state.dealer;
      const hasSuit = state.hands[dealer].some((c) => c.suit === next.starterCard.suit);
      if (hasSuit) {
        next.scores[dealer] += 2;
        next.log.push(`Starter ${cardLabel(next.starterCard)} cut. Seat ${dealer} holds the suit: nibs +2.`);
      } else {
        next.log.push(`Starter ${cardLabel(next.starterCard)} cut. No nibs.`);
      }
      next.phase = 'peg';
      next.turn = dealer;
      next.peg = { total: 0, played: [], goes: 0, last: null };
      next.log.push(`Seat ${dealer} starts pegging.`);
      break;
    }
    case 'peg': {
      const peg = next.peg;
      if (move.type === 'go') {
        peg.goes += 1;
        peg.last = { seat, go: true };
        next.log.push(`Seat ${seat} says go.`);
        if (peg.goes >= 2) {
          next.phase = 'show';
          next.showStep = 0;
          next.turn = state.dealer;
          next.log.push(`Pegging ends at ${peg.total}. Dealer shows first.`);
        } else {
          next.turn = other(seat);
        }
        break;
      }
      const { card, hand } = removeCard(state.hands[seat], move.index);
      next.hands[seat] = hand;
      peg.goes = 0;
      const pts = pegPlayPoints(next, seat, card);
      let gained = 0;
      for (const p of pts) {
        next.scores[p.seat] += p.value;
        gained += p.value;
        next.log.push(p.text);
      }
      peg.total += pegValue(card);
      peg.played = peg.played.concat([{ seat, card, total: peg.total, points: pts.map((p) => p.value) }]);
      peg.last = { seat, card, total: peg.total, points: gained };
      next.log.push(`Seat ${seat} plays ${cardLabel(card)} (${pegValue(card)}), total ${peg.total}.`);
      next.turn = other(seat);
      break;
    }
    case 'show': {
      const dealer = state.dealer;
      const step = state.showStep;
      const showSeat = step === 0 ? dealer : other(dealer);
      if (step === 0 || step === 1) {
        const hasJack = state.hands[showSeat].some((c) => c.rank === 11 && c.suit === state.starterCard.suit);
        const { pts, parts } = handScore(state.hands[showSeat].concat([state.starterCard]), hasJack);
        next.scores[showSeat] += pts;
        next.log.push(`Seat ${showSeat} shows ${state.hands[showSeat].map(cardLabel).join(' ')} + ${cardLabel(state.starterCard)}: ${parts.join(', ') || 'nothing'}${pts ? ` +${pts}` : ''}.`);
      } else {
        const cribOwner = step === 2 ? dealer : other(dealer);
        const cribCards = state.discards[cribOwner];
        const hasJack = cribCards.some((c) => c.rank === 11 && c.suit === state.starterCard.suit);
        const { pts, parts } = handScore(cribCards.concat([state.starterCard]), hasJack);
        next.scores[cribOwner] += pts;
        next.log.push(`Seat ${cribOwner}'s crib (${cribCards.map(cardLabel).join(' ')} + ${cardLabel(state.starterCard)}): ${parts.join(', ') || 'nothing'}${pts ? ` +${pts}` : ''}.`);
        if (step === 3) next.cribRevealed = true;
      }
      next.showStep = step + 1;
      if (next.showStep >= 4) {
        finishRound(next);
      } else if (next.showStep === 1) {
        next.turn = other(dealer); // opponent shows their hand
      } else {
        next.turn = dealer; // the dealer scores both cribs
      }
      break;
    }
    default:
      throw new Error('game is over');
  }
  return next;
}

// ---------------------------------------------------------------- result

export function result(state) {
  if (!state || state.phase !== 'gameOver') return null;
  const [a, b] = state.scores;
  const winners = state.winner || [];
  const summary = winners.length === 0
    ? `Tied at ${Math.max(a, b)} — a rare draw.`
    : `Seat ${winners[0]} wins ${Math.max(a, b)} to ${Math.min(a, b)} after ${state.round} rounds.`;
  return { winners, summary };
}

// ---------------------------------------------------------------- view

export function view(state, seat) {
  const spectator = seat === undefined || seat === null || !Number.isInteger(seat) || seat < 0 || seat > 1;
  const dealer = state.dealer;
  return {
    game: id,
    you: spectator ? -1 : seat,
    phase: state.phase,
    round: state.round,
    dealer,
    turn: state.turn,
    target: TARGET,
    scores: state.scores.slice(),
    starterCard: state.starterCard ? { ...state.starterCard } : null,
    // Discards are face-down (crib privacy): a player sees only their own
    // discards; everything is revealed when the round is scored.
    discards: state.discards.map((d, i) => (state.cribRevealed || i === seat ? d.map((c) => ({ ...c })) : [])),
    discardedCounts: state.discards.map((d) => d.length),
    cribCount: state.crib.length,
    crib: state.cribRevealed ? state.discards[dealer].map((c) => ({ ...c })) : [],
    oppCrib: state.cribRevealed ? state.discards[other(dealer)].map((c) => ({ ...c })) : [],
    hand: spectator ? [] : state.hands[seat].map((c) => ({ ...c })),
    opponentHandCount: spectator ? 0 : state.hands[other(seat)].length,
    peg: state.peg ? {
      total: state.peg.total,
      goes: state.peg.goes,
      played: state.peg.played.map((p) => ({ seat: p.seat, card: { ...p.card }, total: p.total })),
      last: state.peg.last
        ? { seat: state.peg.last.seat, go: !!state.peg.last.go, card: state.peg.last.card ? { ...state.peg.last.card } : undefined, total: state.peg.last.total }
        : null,
    } : null,
    showStep: state.showStep,
    winner: state.winner,
    log: state.log.slice(-14),
  };
}

// ---------------------------------------------------------------- bot

function pickAmong(ties, rng) {
  return ties[Math.floor(rng() * ties.length)];
}

export function bot(state, rng = Math.random) {
  const moves = legal(state);
  if (moves.length === 0) throw new Error('no legal moves for bot');
  const seat = state.turn;

  if (state.phase === 'discard') {
    // Enumerate every 2-card discard pair; value = hand strength kept vs crib
    // strength given away. Dealer profits from their own crib; the non-dealer
    // feeds the dealer, so crib strength is discounted for them. Return the
    // first index of the best pair (the second discard is re-decided next turn
    // from the reduced hand).
    const hand = state.hands[seat];
    const n = hand.length;
    const isDealer = seat === state.dealer;
    let bestVal = -Infinity;
    let ties = [];
    for (let a = 0; a < n; a++) {
      for (let b = a + 1; b < n; b++) {
        const kept = hand.filter((_, i) => i !== a && i !== b);
        const dropped = [hand[a], hand[b]];
        const handPts = handScore(kept, false).pts;
        const cribPts = handScore(dropped, false).pts;
        const val = isDealer ? handPts + cribPts : handPts * 2 - cribPts;
        if (val > bestVal) { bestVal = val; ties = [a]; }
        else if (val === bestVal) ties.push(a);
      }
    }
    return { type: 'discard', index: pickAmong(ties, rng) };
  }

  if (state.phase === 'cut' || state.phase === 'show') return { type: state.phase === 'cut' ? 'cut' : 'show' };

  // Pegging: greedy on immediate points with positional adjustment.
  let bestVal = -Infinity;
  let ties = [];
  for (const m of moves) {
    let val;
    if (m.type === 'go') {
      val = -5;
    } else {
      const card = state.hands[seat][m.index];
      const probe = clone(state);
      const pts = pegPlayPoints(probe, seat, card);
      const gained = pts.reduce((s, p) => s + p.value, 0);
      const total = probe.peg.total + pegValue(card);
      val = gained * 10;
      if (total >= 21 && total + 10 <= 31) val -= 3; // keep opponent from a free 31
      if (total >= 29) val += 5; // press the advantage
    }
    if (val > bestVal) { bestVal = val; ties = [m]; }
    else if (val === bestVal) ties.push(m);
  }
  return pickAmong(ties, rng);
}

// ---------------------------------------------------------------- render

let styleInjected = false;
function ensureStyle() {
  if (styleInjected || typeof document === 'undefined') return;
  const el = document.createElement('style');
  el.textContent = `
.crib-wrap{font-family:system-ui,sans-serif;color:#f3ecd8;max-width:720px;margin:0 auto;padding:8px}
.crib-board{background:#14432a;border:2px solid #0c2c1b;border-radius:12px;padding:12px}
.crib-title{margin:0 0 8px;font-size:1.2rem}
.crib-scores{display:flex;gap:16px;flex-wrap:wrap;margin-bottom:8px}
.crib-score{background:#0c2c1b;border-radius:8px;padding:6px 10px;min-width:120px}
.crib-score.active{outline:2px solid #ffd166}
.crib-peg{font-size:1.3rem;font-weight:700;margin:6px 0}
.crib-cards{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0;align-items:center}
.crib-card{background:#fdf6e3;color:#222;border:1px solid #999;border-radius:6px;
  min-width:44px;min-height:60px;font-size:1.05rem;display:flex;align-items:center;
  justify-content:center;padding:4px;cursor:pointer}
.crib-card:disabled{opacity:.55;cursor:default}
.crib-card.red{color:#b3261e}
.crib-actions{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
.crib-btn{background:#ffd166;color:#222;border:0;border-radius:8px;padding:10px 14px;
  font-size:1rem;min-height:44px;cursor:pointer}
.crib-log{background:#0c2c1b;border-radius:8px;padding:8px;font-size:.85rem;max-height:140px;overflow:auto;white-space:pre-line}
.crib-rules{margin-top:8px;font-size:.85rem}
.crib-rules summary{cursor:pointer;min-height:44px}
@media (max-width:480px){.crib-card{min-width:38px;min-height:52px}}
`;
  document.head.appendChild(el);
  styleInjected = true;
}

const isRed = (c) => c.suit === 1 || c.suit === 2;

export function render(root, view, moves, send) {
  if (!root || typeof document === 'undefined') return;
  ensureStyle();
  root.textContent = '';
  const wrap = document.createElement('div');
  wrap.className = 'crib-wrap';
  const board = document.createElement('div');
  board.className = 'crib-board';
  wrap.appendChild(board);

  const title = document.createElement('h2');
  title.className = 'crib-title';
  title.textContent = `Cribbage — round ${view.round} · first to ${view.target}`;
  board.appendChild(title);

  const scores = document.createElement('div');
  scores.className = 'crib-scores';
  scores.setAttribute('aria-label', 'Scores');
  for (let s = 0; s < 2; s++) {
    const box = document.createElement('div');
    box.className = 'crib-score' + (view.turn === s && view.phase !== 'gameOver' ? ' active' : '');
    const who = view.you === s ? 'You' : `Seat ${s}`;
    box.textContent = `${who}${view.dealer === s ? ' (dealer)' : ''}: ${view.scores[s]}`;
    scores.appendChild(box);
  }
  board.appendChild(scores);

  if (view.peg) {
    const peg = document.createElement('div');
    peg.className = 'crib-peg';
    const last = view.peg.last;
    peg.textContent = `Peg count: ${view.peg.total} · last: ${
      last ? (last.go ? `seat ${last.seat} goes` : `${cardLabel(last.card)} → ${last.total}`) : '—'
    }`;
    board.appendChild(peg);
  }

  const table = document.createElement('div');
  table.className = 'crib-cards';
  table.setAttribute('aria-label', 'Table');
  if (view.starterCard) {
    const st = document.createElement('span');
    st.className = 'crib-card' + (isRed(view.starterCard) ? ' red' : '');
    st.textContent = `${cardLabel(view.starterCard)} starter`;
    table.appendChild(st);
  }
  const cribLabel = document.createElement('span');
  cribLabel.textContent = view.crib.length
    ? `Crib (${view.crib.length} cards, revealed)`
    : `Crib (${view.cribCount} hidden cards)`;
  table.appendChild(cribLabel);
  for (const c of view.crib) {
    const el = document.createElement('span');
    el.className = 'crib-card' + (isRed(c) ? ' red' : '');
    el.textContent = cardLabel(c);
    table.appendChild(el);
  }
  board.appendChild(table);

  const disc = document.createElement('div');
  disc.className = 'crib-cards';
  disc.setAttribute('aria-label', 'Discards');
  for (let s = 0; s < 2; s++) {
    if (view.discards[s] && view.discards[s].length) {
      for (const c of view.discards[s]) {
        const el = document.createElement('span');
        el.className = 'crib-card' + (isRed(c) ? ' red' : '');
        el.textContent = `${cardLabel(c)} (seat ${s})`;
        disc.appendChild(el);
      }
    } else if (view.discardedCounts && view.discardedCounts[s] > 0) {
      const el = document.createElement('span');
      el.textContent = `seat ${s}: ${view.discardedCounts[s]} card(s) face down`;
      disc.appendChild(el);
    }
  }
  board.appendChild(disc);

  const active = view.you >= 0 && view.turn === view.you && view.phase !== 'gameOver';
  const canMove = active && Array.isArray(moves) && moves.length > 0;

  if (view.hand && view.hand.length) {
    const handLabel = document.createElement('div');
    handLabel.textContent = view.you === view.dealer ? 'Your hand (dealer)' : 'Your hand';
    board.appendChild(handLabel);
    const hand = document.createElement('div');
    hand.className = 'crib-cards';
    hand.setAttribute('aria-label', 'Your hand');
    view.hand.forEach((c, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'crib-card' + (isRed(c) ? ' red' : '');
      btn.textContent = cardLabel(c);
      btn.setAttribute('aria-label', `${cardLabel(c)}, peg value ${pegValue(c)}`);
      if (canMove && (view.phase === 'discard' || view.phase === 'peg')) {
        btn.addEventListener('click', () => send({ type: view.phase, index: i }));
      } else {
        btn.disabled = true;
      }
      hand.appendChild(btn);
    });
    board.appendChild(hand);
  } else if (view.opponentHandCount) {
    const info = document.createElement('div');
    info.textContent = `Opponent holds ${view.opponentHandCount} cards.`;
    board.appendChild(info);
  }

  const actions = document.createElement('div');
  actions.className = 'crib-actions';
  if (canMove) {
    if (view.phase === 'cut') {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'crib-btn';
      b.textContent = 'Cut for the starter';
      b.addEventListener('click', () => send({ type: 'cut' }));
      actions.appendChild(b);
    }
    if (view.phase === 'show') {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'crib-btn';
      b.textContent = view.showStep < 2 ? 'Show hand' : 'Score crib';
      b.addEventListener('click', () => send({ type: 'show' }));
      actions.appendChild(b);
    }
    if (view.phase === 'peg' && moves.some((m) => m.type === 'go')) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'crib-btn';
      b.textContent = 'Go';
      b.addEventListener('click', () => send({ type: 'go' }));
      actions.appendChild(b);
    }
  }
  board.appendChild(actions);

  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  if (view.phase === 'gameOver') {
    const r = result({ phase: 'gameOver', winner: view.winner, scores: view.scores, round: view.round });
    status.textContent = r.summary;
  } else if (active) {
    status.textContent = 'Your move.';
  } else {
    status.textContent = `Waiting for seat ${view.turn}…`;
  }
  board.appendChild(status);

  const log = document.createElement('div');
  log.className = 'crib-log';
  log.setAttribute('aria-label', 'Game log');
  log.textContent = view.log.join('\n');
  board.appendChild(log);

  const rules = document.createElement('details');
  rules.className = 'crib-rules';
  const summary = document.createElement('summary');
  summary.textContent = 'Rules (inline)';
  rules.appendChild(summary);
  const body = document.createElement('div');
  body.textContent =
    'Two players, 52-card deck, first to 121. Each is dealt 6 cards. The '
    + 'non-dealer discards 2 to the light (the dealer scores it), then the '
    + 'dealer discards 2 to their own crib. The non-dealer cuts a starter '
    + 'card; if the dealer holds a card of the starter suit they score 2 '
    + '(nibs). Pegging: the dealer leads; players alternate one card, adding '
    + 'to a running total up to 31. Score 15s (+2 per combination), pairs '
    + '(+2, triple +6, quadruple +12), runs of 3+ consecutive ranks (run '
    + 'length), and hitting exactly 31 (+2). Say go only when no card can be '
    + 'played; two gos in a row end pegging. Then the dealer shows and scores '
    + 'their hand with the starter, then the opponent, then each crib is '
    + 'scored. A jack of the starter suit in hand or crib is his knob (+1). '
    + 'Aces are low in runs and count 1 pegging; 10, J, Q, K count 10. The '
    + 'dealer rotates each round.';
  rules.appendChild(body);
  board.appendChild(rules);

  root.appendChild(wrap);
}