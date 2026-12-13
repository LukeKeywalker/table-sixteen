// Spades — four-player Spades with opposite-seat partnerships.
//
// Seats 0 and 2 form one team; seats 1 and 3 form the other. Each hand has a
// bidding phase (bids of 0..13 or nil), then 13 tricks. You must follow the
// led suit if you can; spades are trump. Spades cannot be led until they are
// "broken" (a spade has been played, or a player discarded a void suit).
//
// Scoring: each non-nil bid met earns 10 x bid, plus 1 point ("bag") per
// overtrick. Missed bids cost 10 x bid. Nil bids win or lose 100 for the
// team. When a team's bags reach 10, 100 points are subtracted. First team
// to reach 250 points wins.
//
// Card encoding: integers 0..51. suit = Math.floor(id / 13), rank = id % 13
// (0 = 2 .. 12 = Ace). Suits: 0 clubs, 1 diamonds, 2 hearts, 3 spades.
//
// Moves are JSON objects:
//   {type:"bid", nil:true}        during bidding
//   {type:"bid", count:0..13}     during bidding
//   {type:"play", card:id}        during a trick
//
// State is plain JSON. apply() never mutates its input. Re-deals for later
// hands use a PRNG seeded from public information (hand number and scores),
// so apply() itself never needs randomness.

export const id = "spades";
export const name = "Spades";
export const min = 4;
export const max = 4;

const SUIT_SYMBOLS = ["\u2663", "\u2666", "\u2665", "\u2660"];
const RANK_LABELS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
const SPADES = 3;
const TARGET = 250;
const BAG_LIMIT = 10;
const BAG_PENALTY = 100;

export function cardName(cardId) {
  const suit = Math.floor(cardId / 13);
  const rank = cardId % 13;
  return `${RANK_LABELS[rank]}${SUIT_SYMBOLS[suit]}`;
}

function suitOf(cardId) {
  return Math.floor(cardId / 13);
}

function rankOf(cardId) {
  return cardId % 13;
}

function sortHand(hand) {
  return hand.slice().sort((a, b) => suitOf(a) - suitOf(b) || rankOf(b) - rankOf(a));
}

function shuffledDeck(rng) {
  const deck = [];
  for (let i = 0; i < 52; i++) deck.push(i);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function freshHands(rng) {
  const deck = shuffledDeck(rng);
  const hands = [];
  for (let s = 0; s < 4; s++) hands.push(sortHand(deck.slice(s * 13, s * 13 + 13)));
  return hands;
}

function teamOf(seat) {
  return seat % 2;
}

export function create(n = 4, rng = Math.random) {
  if (n !== 4) throw new Error("Spades requires exactly 4 players");
  const hands = freshHands(rng);
  return {
    players: n,
    turn: 0,
    phase: "bid", // bid | play | gameover
    hand: 1,
    hands,
    bids: [null, null, null, null], // {nil:true} | {count:number}
    bidCount: 0,
    bidStarter: 0,
    leader: 0,
    trick: [], // [{seat, card}]
    spadesBroken: false,
    tricksWon: [0, 0, 0, 0], // current hand, per seat
    teamScores: [0, 0],
    bags: [0, 0],
    lastHand: null, // scoring summary of the previous hand (public)
  };
}

function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

// Small deterministic PRNG (mulberry32) for re-deals; seeded from public info.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function redealRng(state) {
  let seed = state.hand * 7919 + 104729;
  for (const sc of state.teamScores) seed = (seed * 31 + sc + 7) >>> 0;
  for (const b of state.bags) seed = (seed * 17 + b + 3) >>> 0;
  return mulberry32(seed);
}

// ---------------------------------------------------------------------------
// Legal moves
// ---------------------------------------------------------------------------

function teamBidTotal(state, team) {
  let total = 0;
  for (let s = team; s < 4; s += 2) {
    const b = state.bids[s];
    if (b && !b.nil) total += b.count;
  }
  return total;
}

function legalBids(state) {
  const seat = state.turn;
  const team = teamOf(seat);
  const room = 13 - teamBidTotal(state, team);
  const moves = [{ type: "bid", nil: true }];
  for (let c = 0; c <= Math.min(13, room); c++) moves.push({ type: "bid", count: c });
  return moves;
}

function legalPlays(state) {
  const hand = state.hands[state.turn];
  if (state.trick.length === 0) {
    // Leading: no spades until spades are broken, unless the whole hand is spades.
    if (!state.spadesBroken) {
      const nonSpades = hand.filter((c) => suitOf(c) !== SPADES);
      const cards = nonSpades.length > 0 ? nonSpades : hand;
      return cards.map((card) => ({ type: "play", card }));
    }
    return hand.map((card) => ({ type: "play", card }));
  }
  const ledSuit = suitOf(state.trick[0].card);
  const follow = hand.filter((c) => suitOf(c) === ledSuit);
  const cards = follow.length > 0 ? follow : hand;
  return cards.map((card) => ({ type: "play", card }));
}

export function legal(state) {
  if (state.phase === "bid") return legalBids(state);
  if (state.phase === "play") return legalPlays(state);
  return [];
}

// ---------------------------------------------------------------------------
// Trick resolution and hand scoring
// ---------------------------------------------------------------------------

function trickWinner(trick) {
  const ledSuit = suitOf(trick[0].card);
  let best = trick[0];
  for (const p of trick) {
    const s = suitOf(p.card);
    const bestSuit = suitOf(best.card);
    if (s === SPADES && bestSuit !== SPADES) best = p;
    else if (s === bestSuit && rankOf(p.card) > rankOf(best.card)) best = p;
  }
  return best.seat;
}

function startNextHand(state) {
  state.hand += 1;
  state.phase = "bid";
  state.hands = freshHands(redealRng(state));
  state.bids = [null, null, null, null];
  state.bidCount = 0;
  state.bidStarter = (state.hand - 1) % 4;
  state.leader = state.leader; // winner of the last trick of the previous hand leads
  state.turn = state.bidStarter;
  state.trick = [];
  state.spadesBroken = false;
  state.tricksWon = [0, 0, 0, 0];
}

function scoreHand(state) {
  const teamDelta = [0, 0];
  const bagsAdded = [0, 0];
  const bagPenalties = [0, 0];
  const seatNotes = [];

  for (let s = 0; s < 4; s++) {
    const team = teamOf(s);
    const bid = state.bids[s];
    const t = state.tricksWon[s];
    if (bid && bid.nil) {
      if (t === 0) {
        teamDelta[team] += 100;
        seatNotes.push({ seat: s, nil: true, tricks: 0, made: true });
      } else {
        teamDelta[team] -= 100;
        seatNotes.push({ seat: s, nil: true, tricks: t, made: false });
      }
    } else {
      const b = bid ? bid.count : 0;
      if (t >= b) {
        teamDelta[team] += 10 * b;
        bagsAdded[team] += t - b;
        seatNotes.push({ seat: s, nil: false, bid: b, tricks: t, made: true });
      } else {
        teamDelta[team] -= 10 * b;
        seatNotes.push({ seat: s, nil: false, bid: b, tricks: t, made: false });
      }
    }
  }

  for (let team = 0; team < 2; team++) {
    state.bags[team] += bagsAdded[team];
    while (state.bags[team] >= BAG_LIMIT) {
      state.bags[team] -= BAG_LIMIT;
      teamDelta[team] -= BAG_PENALTY;
      bagPenalties[team] += 1;
    }
    state.teamScores[team] += teamDelta[team];
  }

  state.lastHand = {
    hand: state.hand,
    bids: state.bids.map((b) => (b ? (b.nil ? "nil" : b.count) : null)),
    tricks: state.tricksWon.slice(),
    seatNotes,
    teamDelta,
    bagsAdded,
    bagPenalties,
    teamScores: state.teamScores.slice(),
    bags: state.bags.slice(),
  };

  const t0 = state.teamScores[0];
  const t1 = state.teamScores[1];
  if (t0 >= TARGET || t1 >= TARGET) {
    state.phase = "gameover";
  } else {
    startNextHand(state);
  }
}

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

export function apply(state, move) {
  const next = cloneState(state);
  if (!move || typeof move !== "object") throw new Error("move must be an object");

  if (next.phase === "bid") {
    if (move.type !== "bid") throw new Error("expected a bid move");
    if (move.nil === true && move.count === undefined) {
      // nil is always legal
    } else if (Number.isInteger(move.count) && move.nil === undefined) {
      const c = move.count;
      if (c < 0 || c > 13) throw new Error("bid must be 0..13 or nil");
      const room = 13 - teamBidTotal(next, teamOf(next.turn));
      if (c > room) throw new Error("bid would exceed the partnership cap of 13");
    } else {
      throw new Error("invalid bid move");
    }
    const seat = next.turn;
    next.bids[seat] = move.nil === true ? { nil: true } : { count: move.count };
    next.bidCount += 1;
    if (next.bidCount === 4) {
      next.phase = "play";
      next.turn = next.leader;
      next.trick = [];
      next.spadesBroken = false;
    } else {
      next.turn = (seat + 1) % 4;
    }
    return next;
  }

  if (next.phase === "play") {
    if (move.type !== "play") throw new Error("expected a play move");
    const card = move.card;
    const hand = next.hands[next.turn];
    if (!Number.isInteger(card) || !hand.includes(card)) throw new Error("card not in hand");
    const allowed = legalPlays(next).some((m) => m.card === card);
    if (!allowed) throw new Error("illegal play");

    // Discarding a void non-spade suit also breaks spades.
    if (next.trick.length > 0) {
      const ledSuit = suitOf(next.trick[0].card);
      if (ledSuit !== SPADES && suitOf(card) !== ledSuit) next.spadesBroken = true;
    }
    if (suitOf(card) === SPADES) next.spadesBroken = true;

    next.hands[next.turn] = hand.filter((c) => c !== card);
    next.trick.push({ seat: next.turn, card });

    if (next.trick.length === 4) {
      const winner = trickWinner(next.trick);
      next.tricksWon[winner] += 1;
      next.trick = [];
      next.leader = winner;
      if (next.hands.every((h) => h.length === 0)) {
        scoreHand(next);
      } else {
        next.turn = winner;
      }
    } else {
      next.turn = (next.turn + 1) % 4;
    }
    return next;
  }

  throw new Error("game is over");
}

// ---------------------------------------------------------------------------
// result / view
// ---------------------------------------------------------------------------

export function result(state) {
  if (state.phase !== "gameover") return null;
  const [t0, t1] = state.teamScores;
  let winners;
  let summary;
  if (t0 > t1) {
    winners = [0, 2];
    summary = `Team 1 (seats 1 and 3) wins ${t0} to ${t1}.`;
  } else if (t1 > t0) {
    winners = [1, 3];
    summary = `Team 2 (seats 2 and 4) wins ${t1} to ${t0}.`;
  } else {
    winners = [0, 1, 2, 3];
    summary = `Both teams finished on ${t0} points — a draw.`;
  }
  return { winners, summary };
}

export function view(state, seat) {
  const base = {
    you: seat,
    players: state.players,
    phase: state.phase,
    hand: state.hand,
    turn: state.turn,
    leader: state.leader,
    bids: state.bids.map((b) => (b ? (b.nil ? "nil" : b.count) : null)),
    bidStarter: state.bidStarter,
    trick: state.trick.map((p) => ({ seat: p.seat, card: p.card })),
    tricksWon: state.tricksWon.slice(),
    spadesBroken: state.spadesBroken,
    teamScores: state.teamScores.slice(),
    bags: state.bags.slice(),
    target: TARGET,
    lastHand: state.lastHand ? JSON.parse(JSON.stringify(state.lastHand)) : null,
  };
  if (seat >= 0 && seat < state.players && state.phase !== "gameover") {
    base.yourHand = sortHand(state.hands[seat]);
  }
  if (state.phase === "gameover") {
    base.result = result(state);
  }
  return base;
}

// ---------------------------------------------------------------------------
// Bot
// ---------------------------------------------------------------------------
// The bot acts for the seat whose turn it is. It only ever reads that seat's
// own hand plus public information (trick, bids, tricks won, scores). It
// never inspects other seats' hidden cards.

function highCardPoints(hand) {
  let pts = 0;
  for (const c of hand) {
    const r = rankOf(c);
    if (r === 12) pts += 4;
    else if (r === 11) pts += 3;
    else if (r === 10) pts += 2;
    else if (r === 9) pts += 1;
  }
  return pts;
}

function estimateTricks(hand) {
  const spades = hand.filter((c) => suitOf(c) === SPADES);
  let tricks = 0;
  // Aces are sure-ish winners.
  for (const c of hand) if (rankOf(c) === 12) tricks += 1;
  // Voids and singletons in side suits are ruff candidates; kings in long
  // suits become winners once the ace is gone.
  let kings = 0;
  for (let suit = 0; suit < 3; suit++) {
    const inSuit = hand.filter((c) => suitOf(c) === suit);
    if (inSuit.length === 0) tricks += 0.75;
    else if (inSuit.length === 1 && !inSuit.some((x) => rankOf(x) === 12)) tricks += 0.75;
    else if (inSuit.length >= 4 && inSuit.some((c) => rankOf(c) === 11)) kings += 1;
  }
  tricks += Math.min(kings, 2) * 0.5;
  // Long spade holdings and top spades win tricks once trumps are out.
  const spadeHigh = spades.filter((c) => rankOf(c) >= 10).length; // A, K, Q, J
  tricks += Math.min(spades.length, 5) * 0.35 + spadeHigh * 0.25;
  return tricks;
}

function bidBot(state, rng, opts) {
  const seat = state.turn;
  const hand = state.hands[seat];
  const team = teamOf(seat);
  const room = Math.min(13, 13 - teamBidTotal(state, team));

  const nilOption = opts.find((m) => m.nil === true);
  const pts = highCardPoints(hand);
  const hasSpadeAce = hand.includes(51); // suit 3 rank 12 = 3*13+12 = 51
  const spadeHigh = hand.filter((c) => suitOf(c) === SPADES && rankOf(c) >= 10).length;

  // Weak, flat hands are nil candidates.
  if (nilOption && pts <= 3 && !hasSpadeAce && spadeHigh === 0 && rng() < 0.5) {
    return nilOption;
  }

  const est = estimateTricks(hand);
  const target = Math.max(0, Math.min(room, Math.round(est + (rng() - 0.5) * 0.8)));
  const move = opts.find((m) => m.count === target);
  return move ?? opts[opts.length - 1];
}

function pickLowest(opts, keyFn, rng) {
  const scored = opts.map((m) => ({ m, key: keyFn(m.card) + rng() * 0.4, c: m.card }));
  scored.sort((a, b) => a.key - b.key || a.c - b.c);
  return scored[0].m;
}

function leadingBot(state, rng, opts) {
  const hand = state.hands[state.turn];
  const spades = hand.filter((c) => suitOf(c) === SPADES);
  const spadeAce = hand.includes(51);

  if (opts.length === 1) return opts[0];

  // Draw trumps with the ace of spades once spades are broken.
  if (spadeAce && state.spadesBroken && rng() < 0.8) {
    return opts.find((m) => m.card === 51);
  }
  // With a long strong spade holding, cash high spades.
  if (state.spadesBroken && spades.length >= 4 && spades.some((c) => rankOf(c) >= 11)) {
    return pickLowest(opts, (c) => (suitOf(c) === SPADES ? 100 - rankOf(c) : 200 + rankOf(c)), rng);
  }
  // Otherwise lead the lowest card of the longest side suit.
  const counts = [0, 0, 0, 0];
  for (const c of hand) counts[suitOf(c)]++;
  return pickLowest(opts, (c) => {
    const s = suitOf(c);
    const side = s !== SPADES;
    return (side ? 0 : 100) + (side ? (13 - counts[s]) * 4 : 0) + rankOf(c);
  }, rng);
}

function followingBot(state, rng, opts) {
  const seat = state.turn;
  const hand = state.hands[seat];
  const trick = state.trick;
  const ledSuit = suitOf(trick[0].card);
  const currentWinner = trickWinner(trick);
  const partnerSeat = (seat + 2) % 4;
  const partnerNil = state.bids[partnerSeat] && state.bids[partnerSeat].nil;
  const myNil = state.bids[seat] && state.bids[seat].nil;
  const spadesInTrick = trick.filter((p) => suitOf(p.card) === SPADES).length;

  // Would playing card c be the winning card right now?
  function wouldWin(c) {
    const fake = trick.concat([{ seat, card: c }]);
    return trickWinner(fake) === seat;
  }

  // Nil bidders must avoid winning tricks.
  if (myNil) {
    // Play the card least likely to win, lowest first.
    return pickLowest(opts, (c) => (wouldWin(c) ? 1000 + rankOf(c) : rankOf(c)), rng);
  }

  // If we already win the trick, play low and let it ride (unless partner is
  // nil and about to be caught... a low card cannot take the trick anyway).
  if (currentWinner === seat) {
    return pickLowest(opts, (c) => rankOf(c) + (suitOf(c) === SPADES && spadesInTrick === 0 ? 50 : 0), rng);
  }

  // Partner is winning: keep it low, save high cards.
  if (currentWinner === partnerSeat && !partnerNil) {
    return pickLowest(opts, (c) => rankOf(c) + (wouldWin(c) ? 100 : 0), rng);
  }

  // An opponent is winning: try to take the trick with the cheapest winner.
  const winners = opts.filter((m) => wouldWin(m.card));
  if (winners.length > 0) {
    const cheapest = winners.reduce((a, b) => {
      const ka = rankOf(a.card) + (suitOf(a.card) === SPADES ? 100 : 0);
      const kb = rankOf(b.card) + (suitOf(b.card) === SPADES ? 100 : 0);
      return kb < ka ? b : a;
    });
    // Don't burn a high spade to win a trick worth little. Rank the card that
    // currently stands highest among led-suit and spade cards in the trick.
    const contenders = trick.filter((p) => suitOf(p.card) === ledSuit || suitOf(p.card) === SPADES);
    const bestNow = contenders.length === 0 ? 0 : Math.max(...contenders.map((p) => rankOf(p.card)));
    const bid = state.bids[seat];
    const stillNeedsTricks = bid && !bid.nil && state.tricksWon[seat] < bid.count;
    const worthIt = bestNow >= 7 || hand.length <= 3 || stillNeedsTricks;
    if (worthIt) return cheapest;
  }
  // Can't (or won't) win: dump the lowest card, avoiding spades when discarding.
  return pickLowest(opts, (c) => {
    const discarding = suitOf(c) !== ledSuit;
    return rankOf(c) + (discarding && suitOf(c) === SPADES ? 60 : 0) + (discarding ? 10 : 0);
  }, rng);
}

export function bot(state, rng = Math.random) {
  const opts = legal(state);
  if (opts.length === 0) throw new Error("no legal moves");
  if (state.phase === "bid") return bidBot(state, rng, opts);
  if (state.phase === "play") {
    if (state.trick.length === 0) return leadingBot(state, rng, opts);
    return followingBot(state, rng, opts);
  }
  return opts[0];
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const STYLE = `
.sp-wrap{font-family:system-ui,sans-serif;color:#f2f2f5;display:flex;flex-direction:column;gap:12px}
.sp-board{background:#1b2333;border:2px solid #38445c;border-radius:12px;padding:12px}
.sp-teams{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px}
.sp-team{background:#10151f;border-radius:8px;padding:6px 10px;font-size:14px;min-width:140px}
.sp-team-a{border-left:4px solid #6ea8fe}
.sp-team-b{border-left:4px solid #ff8fa3}
.sp-team b{color:#ffd166}
.sp-seats{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
.sp-seat{background:#10151f;border-radius:8px;padding:4px 8px;font-size:13px}
.sp-seat.sp-me{outline:2px solid #ffd166}
.sp-msg{font-size:15px;background:#10151f;border-radius:8px;padding:8px 10px;margin-bottom:8px}
.sp-trick{display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:8px;margin:10px 0}
.sp-slot{background:#141b28;border-radius:8px;padding:8px;text-align:center;min-height:76px}
.sp-slot .sp-who{font-size:12px;color:#aeb8cc;display:block;margin-bottom:4px}
.sp-card{display:inline-block;background:#fdfdfd;color:#111;border:2px solid #444;border-radius:8px;
  padding:10px 8px;font-size:18px;min-width:52px;min-height:44px;cursor:pointer;font-weight:bold}
.sp-card.sp-red{color:#b3261e}
.sp-card.sp-spade{color:#111}
.sp-card:disabled{opacity:.4;cursor:not-allowed}
.sp-card[aria-pressed="true"]{outline:3px solid #ffd166;transform:translateY(-4px)}
.sp-hand{display:flex;flex-wrap:wrap;gap:8px}
.sp-bids{display:flex;flex-wrap:wrap;gap:6px}
.sp-bid-btn{background:#2a3550;color:#f2f2f5;border:2px solid #4a5a7d;border-radius:8px;
  padding:8px 12px;font-size:15px;min-height:44px;min-width:44px;cursor:pointer}
.sp-bid-btn:disabled{opacity:.4;cursor:not-allowed}
.sp-bid-btn.sp-nil{background:#5c2a3a;border-color:#8d4a5f}
.sp-label{font-size:14px;color:#c7cfdc;margin:8px 0 4px}
.sp-last{font-size:13px;color:#c7cfdc;background:#10151f;border-radius:8px;padding:6px 10px;margin-top:8px}
`;

const RULES = `Spades rules: 4 players in two partnerships — seats 1 & 3 versus seats 2 & 4.
Each hand: bid 0..13 (your partnership total may not exceed 13) or bid nil.
Follow the led suit if you can. Spades are trump and cannot be led until broken
(a spade is played, or a player discards a void suit). Highest spade wins if any
were played, otherwise the highest card of the led suit.
Scoring: meeting your bid earns 10 x bid; each overtrick is one "bag"; missing a
bid costs 10 x bid. Nil wins or loses 100 for your team. At 10 bags your team
loses 100 points. First team to reach ${TARGET} points wins the match.`;

function teamName(team) {
  return team === 0 ? "Team 1 (seats 1 & 3)" : "Team 2 (seats 2 & 4)";
}

function bidLabel(b) {
  if (b === null || b === undefined) return "—";
  return b === "nil" ? "Nil" : String(b);
}

export function render(root, viewState, moves, send) {
  if (!root) throw new Error("render needs a root element");
  const doc = root.ownerDocument || (typeof document !== "undefined" ? document : null);
  if (!doc) throw new Error("no document available");
  root.innerHTML = "";

  let style = root.ownerDocument.getElementById("sp-style");
  if (!style) {
    style = doc.createElement("style");
    style.id = "sp-style";
    style.textContent = STYLE;
    doc.head.appendChild(style);
  }

  const wrap = doc.createElement("div");
  wrap.className = "sp-wrap";

  const details = doc.createElement("details");
  const summary = doc.createElement("summary");
  summary.textContent = "Rules";
  details.appendChild(summary);
  const rulesText = doc.createElement("p");
  rulesText.textContent = RULES;
  details.appendChild(rulesText);
  wrap.appendChild(details);

  const board = doc.createElement("div");
  board.className = "sp-board";

  // Team scoreboard.
  const teams = doc.createElement("div");
  teams.className = "sp-teams";
  teams.setAttribute("aria-label", "Team scores");
  for (let team = 0; team < 2; team++) {
    const chip = doc.createElement("div");
    chip.className = `sp-team ${team === 0 ? "sp-team-a" : "sp-team-b"}`;
    chip.textContent = "";
    const b = doc.createElement("b");
    b.textContent = `${teamName(team)}: ${viewState.teamScores[team]} pts`;
    chip.appendChild(b);
    chip.appendChild(doc.createTextNode(` — bags ${viewState.bags[team]}/${BAG_LIMIT}`));
    teams.appendChild(chip);
  }
  board.appendChild(teams);

  // Per-seat status: bid and tricks won.
  const seatRow = doc.createElement("div");
  seatRow.className = "sp-seats";
  for (let s = 0; s < viewState.players; s++) {
    const chip = doc.createElement("span");
    chip.className = "sp-seat" + (s === viewState.you ? " sp-me" : "");
    chip.textContent = `Seat ${s + 1}: bid ${bidLabel(viewState.bids[s])}, tricks ${viewState.tricksWon[s]}`;
    seatRow.appendChild(chip);
  }
  board.appendChild(seatRow);

  // Turn / phase guidance.
  const msg = doc.createElement("div");
  msg.className = "sp-msg";
  msg.setAttribute("role", "status");
  if (viewState.phase === "gameover") {
    msg.textContent = viewState.result ? viewState.result.summary : "Game over.";
  } else if (viewState.phase === "bid") {
    msg.textContent =
      viewState.turn === viewState.you
        ? `Hand ${viewState.hand}: your bid. Choose 0–13 or nil.`
        : `Hand ${viewState.hand}: waiting for seat ${viewState.turn + 1} to bid.`;
  } else if (viewState.turn === viewState.you) {
    msg.textContent =
      viewState.trick.length === 0
        ? `Hand ${viewState.hand}: your lead.${viewState.spadesBroken ? "" : " Spades are not broken yet — lead any other suit."}`
        : `Hand ${viewState.hand}: your turn — follow the led suit if you can.`;
  } else {
    msg.textContent = `Hand ${viewState.hand}: waiting for seat ${viewState.turn + 1}...`;
  }
  board.appendChild(msg);

  // Current trick.
  const trickArea = doc.createElement("div");
  trickArea.className = "sp-trick";
  trickArea.setAttribute("aria-label", "Current trick");
  for (let s = 0; s < viewState.players; s++) {
    const slot = doc.createElement("div");
    slot.className = "sp-slot";
    const who = doc.createElement("span");
    who.className = "sp-who";
    who.textContent =
      s === viewState.you ? `Seat ${s + 1} (you)` : `Seat ${s + 1} · ${teamOf(s) === teamOf(viewState.you) ? "ally" : "rival"}`;
    slot.appendChild(who);
    const played = viewState.trick.find((p) => p.seat === s);
    if (played) {
      const el = doc.createElement("span");
      const suit = suitOf(played.card);
      el.className = "sp-card" + (suit === 1 || suit === 2 ? " sp-red" : "");
      el.textContent = cardName(played.card);
      el.setAttribute("aria-label", `${cardName(played.card)} played by seat ${s + 1}`);
      slot.appendChild(el);
    }
    trickArea.appendChild(slot);
  }
  board.appendChild(trickArea);

  // Previous hand summary.
  if (viewState.lastHand && viewState.phase !== "gameover") {
    const last = doc.createElement("div");
    last.className = "sp-last";
    const lh = viewState.lastHand;
    last.textContent =
      `Hand ${lh.hand}: ` +
      lh.seatNotes.map((n) =>
        n.nil
          ? `seat ${n.seat + 1} nil ${n.made ? "made (+100)" : `failed (${n.tricks} tricks, −100)`}`
          : `seat ${n.seat + 1} bid ${n.bid} took ${n.tricks} ${n.made ? "(made)" : "(missed)"}`,
      ).join("; ") +
      ` — team scores ${lh.teamScores[0]} / ${lh.teamScores[1]}.`;
    board.appendChild(last);
  }

  // Controls: bidding or playing.
  if (viewState.phase === "bid" && viewState.turn === viewState.you && moves.length > 0) {
    const label = doc.createElement("div");
    label.className = "sp-label";
    label.textContent = "Your bid:";
    board.appendChild(label);
    const bidRow = doc.createElement("div");
    bidRow.className = "sp-bids";
    for (const m of moves) {
      const btn = doc.createElement("button");
      btn.type = "button";
      if (m.nil === true) {
        btn.className = "sp-bid-btn sp-nil";
        btn.textContent = "Nil";
        btn.setAttribute("aria-label", "Bid nil");
      } else {
        btn.className = "sp-bid-btn";
        btn.textContent = String(m.count);
        btn.setAttribute("aria-label", `Bid ${m.count}`);
      }
      btn.addEventListener("click", () => send(m));
      bidRow.appendChild(btn);
    }
    board.appendChild(bidRow);
  } else if (viewState.phase !== "gameover" && (viewState.yourHand || []).length > 0) {
    const label = doc.createElement("div");
    label.className = "sp-label";
    label.textContent = viewState.turn === viewState.you ? "Your hand — tap a card to play:" : "Your hand:";
    board.appendChild(label);
    const hand = doc.createElement("div");
    hand.className = "sp-hand";
    hand.setAttribute("aria-label", "Your hand");
    for (const card of viewState.yourHand) {
      const btn = doc.createElement("button");
      btn.type = "button";
      const suit = suitOf(card);
      btn.className = "sp-card" + (suit === 1 || suit === 2 ? " sp-red" : "");
      btn.textContent = cardName(card);
      btn.setAttribute("aria-label", cardName(card));
      const move = moves.find((m) => m.type === "play" && m.card === card);
      btn.disabled = !move;
      if (move) btn.addEventListener("click", () => send(move));
      hand.appendChild(btn);
    }
    board.appendChild(hand);
  }

  wrap.appendChild(board);
  root.appendChild(wrap);
}