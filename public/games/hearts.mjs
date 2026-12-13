// Hearts — four-player Hearts with passing, following suit, breaking hearts,
// shooting the moon, and scoring until someone reaches 100 penalty points.
//
// Card encoding: integers 0..51. suit = Math.floor(id / 13), rank = id % 13 (0 = 2 .. 12 = Ace).
// Suits: 0 clubs, 1 diamonds, 2 hearts, 3 spades. The 2 of clubs is id 0, Queen of spades is id 50.
//
// Moves are JSON objects:
//   {type:"pass", cards:[a,b,c]}  during the passing phase (hand 1, 2 and 4)
//   {type:"play", card:id}        during a trick
//
// State is plain JSON. apply() never mutates its input.

export const id = "hearts";
export const name = "Hearts";
export const min = 4;
export const max = 4;

const SUIT_SYMBOLS = ["\u2663", "\u2666", "\u2665", "\u2660"];
const SUIT_NAMES = ["clubs", "diamonds", "hearts", "spades"];
const RANK_LABELS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];

const QUEEN_SPADES = 50; // 3*13 + 11
const TWO_CLUBS = 0;
const GAME_TARGET = 100;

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

function combinations(arr, k) {
  const out = [];
  const combo = [];
  function rec(start) {
    if (combo.length === k) {
      out.push(combo.slice());
      return;
    }
    for (let i = start; i < arr.length; i++) {
      combo.push(arr[i]);
      rec(i + 1);
      combo.pop();
    }
  }
  rec(0);
  return out;
}

// Passing direction per hand number: left, right, none, left again.
function passOffset(handNumber, n) {
  const table = [1, n - 1, null, 1];
  return table[(handNumber - 1) % 4];
}

function freshHands(n, rng) {
  const deck = shuffledDeck(rng);
  const hands = [];
  for (let s = 0; s < n; s++) hands.push(sortHand(deck.slice(s * 13, s * 13 + 13)));
  return hands;
}

export function create(n = 4, rng = Math.random) {
  if (n !== 4) throw new Error("Hearts requires exactly 4 players");
  const hands = freshHands(n, rng);
  const leader = 0;
  return {
    players: n,
    turn: leader,
    phase: "pass", // pass | play | gameover
    hand: 1,
    hands,
    scores: new Array(n).fill(0),
    passDir: passOffset(1, n),
    passBuffer: hands.map(() => []),
    passCount: 0,
    leader,
    trick: [], // [{seat, card}]
    leadDone: false, // first lead of the hand happened (2-of-clubs rule window)
    brokenHearts: false,
    brokenQueen: false,
  };
}

function legalPasses(state) {
  const hand = state.hands[state.turn];
  return combinations(hand, 3).map((cards) => ({ type: "pass", cards: cards.slice().sort((a, b) => a - b) }));
}

function canLead(cardId, brokenHearts) {
  if (brokenHearts) return true;
  return suitOf(cardId) !== 2 && cardId !== QUEEN_SPADES;
}

function legalPlays(state) {
  const hand = state.hands[state.turn];
  if (state.trick.length === 0) {
    // First lead of the hand: must play the 2 of clubs if held.
    if (!state.leadDone && hand.includes(TWO_CLUBS)) {
      return [{ type: "play", card: TWO_CLUBS }];
    }
    let cards = hand.filter((c) => canLead(c, state.brokenHearts));
    if (cards.length === 0) cards = hand.slice(); // degenerate fallback
    return cards.map((card) => ({ type: "play", card }));
  }
  const ledSuit = suitOf(state.trick[0].card);
  const follow = hand.filter((c) => suitOf(c) === ledSuit);
  const cards = follow.length > 0 ? follow : hand.slice();
  return cards.map((card) => ({ type: "play", card }));
}

export function legal(state) {
  if (state.phase === "pass") return legalPasses(state);
  if (state.phase === "play") return legalPlays(state);
  return [];
}

function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

// Small deterministic PRNG (mulberry32) used for re-deals so state stays plain JSON.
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
  for (const s of state.scores) seed = (seed * 31 + s) >>> 0;
  return mulberry32(seed);
}

function finishHand(state) {
  const n = state.players;
  // heartsTaken / queenTaken are accumulated on state during play.
  const hearts = state.heartsTaken || new Array(n).fill(0);
  const queen = state.queenTaken || new Array(n).fill(0);
  let moonSeat = -1;
  for (let s = 0; s < n; s++) {
    if (hearts[s] === 13 && queen[s] === 1) moonSeat = s;
  }
  if (moonSeat >= 0) {
    // Shooting the moon: shooter takes no points, everyone else takes 26.
    for (let s = 0; s < n; s++) state.scores[s] += s === moonSeat ? 0 : 26;
  } else {
    const points = hearts.map((h, i) => h + queen[i] * 13);
    for (let s = 0; s < n; s++) state.scores[s] += points[s];
  }
  const reached = state.scores.some((sc) => sc >= GAME_TARGET);
  if (reached) {
    state.phase = "gameover";
    return;
  }
  // Next hand.
  state.hand += 1;
  state.trick = [];
  state.leadDone = false;
  state.brokenHearts = false;
  state.brokenQueen = false;
  state.heartsTaken = null;
  state.queenTaken = null;
  state.leader = (state.hand - 1) % n;
  state.turn = state.leader;
  const dir = passOffset(state.hand, n);
  state.passDir = dir;
  state.phase = dir === null ? "play" : "pass";
  state.hands = freshHands(n, redealRng(state));
  state.passBuffer = state.hands.map(() => []);
  state.passCount = 0;
}

export function apply(state, move) {
  const next = cloneState(state);
  if (!move || typeof move !== "object") throw new Error("move must be an object");

  if (next.phase === "pass") {
    if (move.type !== "pass") throw new Error("expected a pass move");
    const cards = move.cards;
    if (!Array.isArray(cards) || cards.length !== 3) throw new Error("pass must contain exactly 3 cards");
    const seen = new Set();
    for (const c of cards) {
      if (!Number.isInteger(c) || c < 0 || c > 51) throw new Error("invalid card id");
      if (seen.has(c)) throw new Error("duplicate card in pass");
      seen.add(c);
      if (!next.hands[next.turn].includes(c)) throw new Error("passed card not in hand");
    }
    next.passBuffer[next.turn] = cards.slice().sort((a, b) => a - b);
    next.passCount += 1;
    if (next.passCount === next.players) {
      // Rotate: seat s sends its 3 passed cards to (s + dir) % n and receives
      // the 3 cards passed by (s - dir + n) % n, keeping the rest of its own hand.
      const dir = next.passDir;
      const n = next.players;
      const newHands = [];
      for (let s = 0; s < n; s++) {
        const sender = (s - dir + n) % n;
        const sent = new Set(next.passBuffer[sender]);
        const ownPassed = new Set(next.passBuffer[s]);
        const own = next.hands[s].filter((c) => !ownPassed.has(c));
        const received = next.hands[sender].filter((c) => sent.has(c));
        newHands[s] = sortHand(own.concat(received));
      }
      next.hands = newHands;
      next.passBuffer = next.hands.map(() => []);
      next.passCount = 0;
      next.phase = "play";
      next.leader = (next.hand - 1) % n;
      next.turn = next.leader;
      next.trick = [];
      next.leadDone = false;
    } else {
      next.turn = (next.turn + 1) % next.players;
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
    next.hands[next.turn] = hand.filter((c) => c !== card);
    next.trick.push({ seat: next.turn, card });
    if (suitOf(card) === 2) next.brokenHearts = true;
    if (card === QUEEN_SPADES) next.brokenQueen = true;
    next.leadDone = true;
    if (!next.heartsTaken) next.heartsTaken = new Array(next.players).fill(0);
    if (!next.queenTaken) next.queenTaken = new Array(next.players).fill(0);

    if (next.trick.length === next.players) {
      // Resolve the trick: highest card of the led suit wins.
      const ledSuit = suitOf(next.trick[0].card);
      let winner = next.trick[0].seat;
      let best = next.trick[0].card;
      for (const p of next.trick) {
        if (suitOf(p.card) === ledSuit && rankOf(p.card) > rankOf(best)) {
          best = p.card;
          winner = p.seat;
        }
      }
      // The trick winner scores every heart in the trick and the queen of spades,
      // not only the winning card. This is what makes shooting the moon possible.
      for (const p of next.trick) {
        if (suitOf(p.card) === 2) next.heartsTaken[winner] += 1;
        if (p.card === QUEEN_SPADES) next.queenTaken[winner] += 1;
      }
      next.trick = [];
      next.leader = winner;
      if (next.hands.every((h) => h.length === 0)) {
        finishHand(next);
      } else {
        next.turn = winner;
      }
    } else {
      next.turn = (next.turn + 1) % next.players;
    }
    return next;
  }

  throw new Error("game is over");
}

export function result(state) {
  if (state.phase !== "gameover") return null;
  const lowest = Math.min(...state.scores);
  const winners = [];
  for (let s = 0; s < state.scores.length; s++) if (state.scores[s] === lowest) winners.push(s);
  const summary = `Final scores: ${state.scores.map((sc, i) => `seat ${i + 1} ${sc}`).join(", ")}. ` +
    (winners.length === 1
      ? `Seat ${winners[0] + 1} wins with the lowest score.`
      : `Tie for lowest score between seats ${winners.map((w) => w + 1).join(", ")}.`);
  return { winners, summary };
}

export function view(state, seat) {
  const n = state.players;
  const trick = state.trick.map((p) => ({ seat: p.seat, card: p.card }));
  const handCounts = state.hands.map((h) => h.length);
  const base = {
    you: seat,
    players: n,
    phase: state.phase,
    hand: state.hand,
    turn: state.turn,
    leader: state.leader,
    scores: state.scores.slice(),
    handCounts,
    brokenHearts: state.brokenHearts,
    brokenQueen: state.brokenQueen,
    trick,
  };
  if (state.phase === "pass" && state.passDir !== null) {
    base.passTarget = (seat + state.passDir) % n;
  }
  if (state.phase === "gameover") {
    base.result = result(state);
  }
  if (seat >= 0 && seat < n && state.phase !== "gameover") {
    base.yourHand = sortHand(state.hands[seat]);
    // Public record of what this seat passed in earlier hands of the current hand cycle is
    // intentionally omitted; only the current pass buffer matters and it is private until resolved.
  }
  return base;
}

// ---------------------------------------------------------------------------
// Bot
// ---------------------------------------------------------------------------

function passBot(state, rng) {
  const hand = state.hands[state.turn];
  const scored = hand.map((c) => {
    let danger = 0;
    if (c === QUEEN_SPADES) danger = 3;
    else if (suitOf(c) === 2) danger = 1 + rankOf(c) / 20; // higher hearts are worse to keep
    return { c, key: danger * 1000 + rng() };
  });
  scored.sort((a, b) => b.key - a.key);
  const chosen = scored.slice(0, 3).map((e) => e.c).sort((a, b) => a - b);
  return { type: "pass", cards: chosen };
}

function leadingBot(state, rng, opts) {
  if (opts.length === 1) return opts[0];
  const scoring = (c) => suitOf(c) === 2 || c === QUEEN_SPADES;
  const scored = opts.map((m) => {
    const c = m.card;
    // Prefer low junk cards from clubs/diamonds; then low spades; scoring cards last.
    let key = rankOf(c);
    const s = suitOf(c);
    if (s === 0 || s === 1) key += 0; // clubs/diamonds first
    else if (s === 3) key += 100; // spades later
    else key += 200; // hearts (already broken) last
    if (c === QUEEN_SPADES) key += 1000;
    return { m, key: key + rng() * 0.5 };
  });
  scored.sort((a, b) => a.key - b.key);
  return scored[0].m;
}

function followingBot(state, rng, opts) {
  const trick = state.trick;
  const ledSuit = suitOf(trick[0].card);
  const hand = state.hands[state.turn];
  const queenInTrick = trick.some((p) => p.card === QUEEN_SPADES);
  const heartsInTrick = trick.filter((p) => suitOf(p.card) === 2).length;
  const trickPoints = heartsInTrick + (queenInTrick ? 13 : 0);
  const hasQueen = hand.includes(QUEEN_SPADES);

  const sortByKey = (list, keyFn) => {
    const scored = list.map((c) => ({ c, key: keyFn(c) + rng() * 0.5 }));
    scored.sort((a, b) => a.key - b.key);
    return scored.map((e) => e.c);
  };

  const followCards = opts.filter((m) => suitOf(m.card) === ledSuit).map((m) => m.card);
  if (followCards.length > 0) {
    // Taking the trick with the queen of spades on a spade lead is worth it when
    // the trick is safe (no hearts at stake) or already rich in points.
    if (ledSuit === 3 && hasQueen && followCards.includes(QUEEN_SPADES) && !queenInTrick) {
      const safeToTake = heartsInTrick === 0 || trickPoints >= 8 || hand.length <= 4;
      if (safeToTake) return { type: "play", card: QUEEN_SPADES };
    }
    if (ledSuit === 2) {
      // Forced to follow with hearts: dump the lowest.
      const sorted = sortByKey(followCards, (c) => rankOf(c));
      return { type: "play", card: sorted[0] };
    }
    // Follow suit with the lowest card.
    const sorted = sortByKey(followCards, (c) => rankOf(c));
    return { type: "play", card: sorted[0] };
  }

  // Void in the led suit: discard. Prefer low hearts, then low spades,
  // then other low cards; never discard the queen unless forced.
  const sorted = sortByKey(opts.map((m) => m.card), (c) => {
    if (c === QUEEN_SPADES) return 9000;
    if (suitOf(c) === 2) return rankOf(c); // hearts: 0..12, dumped first
    if (suitOf(c) === 3) return 100 + rankOf(c); // spades next
    return 200 + rankOf(c); // clubs/diamonds
  });
  return { type: "play", card: sorted[0] };
}

export function bot(state, rng = Math.random) {
  const opts = legal(state);
  if (opts.length === 0) throw new Error("no legal moves");
  if (state.phase === "pass") return passBot(state, rng);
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
.ht-wrap{font-family:system-ui,sans-serif;color:#eee;display:flex;flex-direction:column;gap:12px}
.ht-board{background:#1d4d2b;border:2px solid #0e2a17;border-radius:12px;padding:12px}
.ht-scores{display:flex;flex-wrap:wrap;gap:8px}
.ht-score{background:#0e2a17;padding:4px 10px;border-radius:8px;font-size:14px}
.ht-score.ht-me{outline:2px solid #ffd166}
.ht-trick{display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:8px;margin:12px 0}
.ht-slot{background:#14371f;border-radius:8px;padding:8px;text-align:center;min-height:74px}
.ht-slot .ht-who{font-size:12px;color:#9fd0ae;display:block;margin-bottom:4px}
.ht-card{display:inline-block;background:#fff;color:#111;border:2px solid #555;border-radius:8px;
  padding:10px 8px;font-size:18px;min-width:52px;cursor:pointer;font-weight:bold}
.ht-card.ht-red{color:#c0392b}
.ht-card:disabled{opacity:.45;cursor:not-allowed}
.ht-card[aria-pressed="true"]{outline:3px solid #ffd166;transform:translateY(-4px)}
.ht-hand{display:flex;flex-wrap:wrap;gap:8px}
.ht-msg{font-size:15px;background:#0e2a17;border-radius:8px;padding:8px 10px}
.ht-actions{display:flex;gap:8px;align-items:center}
.ht-btn{background:#ffd166;color:#222;border:none;border-radius:8px;padding:8px 14px;font-size:15px;cursor:pointer}
.ht-btn:disabled{opacity:.5;cursor:not-allowed}
`;

const RULES = `Hearts rules: 4 players, 13 cards each. Pass three cards (hands 1, 2 and 4).
Follow the led suit if you can. Hearts and the queen of spades cannot be led until hearts are
broken (a heart or the queen has been played). Each heart is 1 penalty point, the queen of
spades is 13. Taking all hearts and the queen ("shooting the moon") gives the shooter 0 and
every opponent 26. Lowest score wins; anyone reaching ${GAME_TARGET} points ends the game.`;

export function render(root, viewState, moves, send) {
  if (!root) throw new Error("render needs a root element");
  const doc = root.ownerDocument || (typeof document !== "undefined" ? document : null);
  if (!doc) throw new Error("no document available");
  root.innerHTML = "";

  let style = root.ownerDocument.getElementById("ht-style");
  if (!style) {
    style = doc.createElement("style");
    style.id = "ht-style";
    style.textContent = STYLE;
    doc.head.appendChild(style);
  }

  const wrap = doc.createElement("div");
  wrap.className = "ht-wrap";

  const details = doc.createElement("details");
  const summary = doc.createElement("summary");
  summary.textContent = "Rules";
  details.appendChild(summary);
  const rulesText = doc.createElement("p");
  rulesText.textContent = RULES;
  details.appendChild(rulesText);
  wrap.appendChild(details);

  const board = doc.createElement("div");
  board.className = "ht-board";

  // Scores
  const scores = doc.createElement("div");
  scores.className = "ht-scores";
  for (let s = 0; s < viewState.players; s++) {
    const chip = doc.createElement("span");
    chip.className = "ht-score" + (s === viewState.you ? " ht-me" : "");
    chip.textContent = `Seat ${s + 1}: ${viewState.scores[s]}`;
    scores.appendChild(chip);
  }
  board.appendChild(scores);

  const msg = doc.createElement("div");
  msg.className = "ht-msg";
  if (viewState.phase === "gameover") {
    const res = viewState.result;
    msg.textContent = res ? res.summary : "Game over.";
  } else if (viewState.phase === "pass") {
    msg.textContent = `Hand ${viewState.hand}: pass 3 cards to seat ${(viewState.passTarget ?? 0) + 1}.`;
  } else if (viewState.turn === viewState.you) {
    msg.textContent = viewState.trick.length === 0
      ? "Your lead. Play any legal card."
      : "Your turn: follow the led suit if you can.";
  } else {
    msg.textContent = `Waiting for seat ${viewState.turn + 1}...`;
  }
  board.appendChild(msg);

  // Trick area
  const trickArea = doc.createElement("div");
  trickArea.className = "ht-trick";
  for (let s = 0; s < viewState.players; s++) {
    const slot = doc.createElement("div");
    slot.className = "ht-slot";
    const who = doc.createElement("span");
    who.className = "ht-who";
    who.textContent = s === viewState.you ? `Seat ${s + 1} (you)` : `Seat ${s + 1}`;
    slot.appendChild(who);
    const played = viewState.trick.find((p) => p.seat === s);
    if (played) {
      const el = doc.createElement("span");
      el.className = "ht-card" + (suitOf(played.card) === 1 || suitOf(played.card) === 2 ? " ht-red" : "");
      el.textContent = cardName(played.card);
      el.setAttribute("aria-label", `${cardName(played.card)} played by seat ${s + 1}`);
      slot.appendChild(el);
    }
    trickArea.appendChild(slot);
  }
  board.appendChild(trickArea);

  // Hand
  const hand = doc.createElement("div");
  hand.className = "ht-hand";
  hand.setAttribute("aria-label", "Your hand");
  const yourHand = viewState.yourHand || [];
  const isPassing = viewState.phase === "pass";
  const selected = new Set();
  let passButton = null;

  if (isPassing && viewState.turn === viewState.you) {
    for (const card of yourHand) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "ht-card" + (suitOf(card) === 1 || suitOf(card) === 2 ? " ht-red" : "");
      btn.textContent = cardName(card);
      btn.setAttribute("aria-pressed", "false");
      btn.setAttribute("aria-label", cardName(card));
      btn.addEventListener("click", () => {
        if (selected.has(card)) {
          selected.delete(card);
          btn.setAttribute("aria-pressed", "false");
        } else if (selected.size < 3) {
          selected.add(card);
          btn.setAttribute("aria-pressed", "true");
        }
        passButton.disabled = selected.size !== 3;
      });
      hand.appendChild(btn);
    }
    const actions = doc.createElement("div");
    actions.className = "ht-actions";
    passButton = doc.createElement("button");
    passButton.type = "button";
    passButton.className = "ht-btn";
    passButton.textContent = "Pass 3 cards";
    passButton.disabled = true;
    const count = doc.createElement("span");
    count.textContent = "Selected: 0/3";
    passButton.addEventListener("click", () => {
      const cards = Array.from(selected).sort((a, b) => a - b);
      send({ type: "pass", cards });
    });
    actions.appendChild(passButton);
    actions.appendChild(count);
    hand.querySelectorAll("button.ht-card").forEach((b) => {
      b.addEventListener("click", () => {
        count.textContent = `Selected: ${selected.size}/3`;
      });
    });
    board.appendChild(actions);
  } else if (viewState.phase !== "gameover") {
    for (const card of yourHand) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "ht-card" + (suitOf(card) === 1 || suitOf(card) === 2 ? " ht-red" : "");
      btn.textContent = cardName(card);
      btn.setAttribute("aria-label", cardName(card));
      const move = moves.find((m) => m.type === "play" && m.card === card);
      btn.disabled = !move;
      if (move) btn.addEventListener("click", () => send(move));
      hand.appendChild(btn);
    }
  }

  if (yourHand.length > 0 || isPassing) {
    const handLabel = doc.createElement("p");
    handLabel.textContent = isPassing && viewState.turn !== viewState.you
      ? "Your hand (waiting to pass):"
      : "Your hand:";
    board.appendChild(handLabel);
  }
  board.appendChild(hand);
  wrap.appendChild(board);
  root.appendChild(wrap);
}