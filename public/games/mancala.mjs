// Mancala (Kalah) — two-player Kalah for Table Sixteen.
//
// Rules (inline, original wording):
// - Each player owns six pits on their side and one store (mancala) at their right.
// - Every pit starts with 4 seeds; 48 seeds total.
// - On your turn, pick up ALL seeds from one of your non-empty pits and sow them
//   one by one counter-clockwise: into each following pit on your side, then your
//   store, then the opponent's pits, skipping the opponent's store, then back to
//   your own pits.
// - Bonus turn: if your last sown seed lands in YOUR store, move again.
// - Capture: if your last seed lands in an EMPTY pit on your side and the pit
//   directly opposite (mirror) holds seeds, you take both piles into your store.
// - The game ends as soon as one player's six pits are all empty. Each player
//   sweeps the seeds remaining in their own pits into their store (final sweep).
// - Most seeds in the store wins; equal counts are a draw.
//
// Board indexing (14 cells):
//   0..5   player 0 pits, left to right from player 0's view
//   6      player 0 store
//   7..12  player 1 pits, left to right from player 1's view
//   13     player 1 store
//
// Move representation: a single JSON number, the absolute pit index the current
// player picks up. Legal moves for seat 0 are 0..5, for seat 1 are 7..12.

export const id = 'mancala';
export const name = 'Mancala (Kalah)';
export const min = 2;
export const max = 2;

export const PITS_PER_SIDE = 6;
export const SEEDS_PER_PIT = 4;

export const rules =
  'Kalah mancala: each player owns six pits and a store. ' +
  'Take all seeds from one of your pits and sow them counter-clockwise, ' +
  'one per pit, into your store but never your opponent\'s. ' +
  'Last seed in your own store? Move again. ' +
  'Last seed in an empty pit on your side? Capture the mirror pit too. ' +
  'When one side is empty, the game ends: sweep your leftovers into your store. ' +
  'Most seeds wins.';

const STORE_OF = [6, 13];

function sidePits(seat) {
  const base = seat * 7;
  return [base, base + 1, base + 2, base + 3, base + 4, base + 5];
}

function totalSeeds(pits) {
  let n = 0;
  for (const v of pits) n += v;
  return n;
}

export function create(n = min, _rng = Math.random) {
  if (!Number.isFinite(n) || n < min) {
    throw new Error(`mancala needs at least ${min} players`);
  }
  // Kalah geometry is fixed: 6 pits x 4 seeds per side. The rng is unused so
  // that setup is fully deterministic.
  const pits = new Array(14).fill(0);
  for (const p of sidePits(0)) pits[p] = SEEDS_PER_PIT;
  for (const p of sidePits(1)) pits[p] = SEEDS_PER_PIT;
  return { pits, turn: 0, over: false, last: null };
}

export function legal(state) {
  if (!state || state.over) return [];
  const out = [];
  for (const p of sidePits(state.turn)) {
    if (state.pits[p] > 0) out.push(p);
  }
  return out;
}

export function apply(state, move) {
  if (!state) throw new Error('missing state');
  if (state.over) throw new Error('game is already finished');
  if (!Number.isInteger(move)) throw new Error('move must be a pit index');
  const base = state.turn * 7;
  if (move < base || move > base + 5) {
    throw new Error('move must be one of your own pits');
  }
  if (state.pits[move] <= 0) throw new Error('that pit is empty');

  const pits = state.pits.slice();
  const seat = state.turn;
  const store = STORE_OF[seat];
  const rivalStore = STORE_OF[1 - seat];

  let seeds = pits[move];
  pits[move] = 0;
  let cursor = move;
  while (seeds > 0) {
    cursor = cursor === 13 ? 0 : cursor + 1;
    if (cursor === rivalStore) continue; // never feed the opponent's store
    pits[cursor] += 1;
    seeds -= 1;
  }

  const landedInOwnStore = cursor === store;
  let captured = false;
  const landedOnOwnSide = cursor >= base && cursor <= base + 5;
  if (landedOnOwnSide && pits[cursor] === 1) {
    // The pit was empty before the drop. Check the mirror pit (0<->12 ... 5<->7).
    const opposite = 12 - cursor;
    if (pits[opposite] > 0) {
      pits[store] += pits[cursor] + pits[opposite];
      pits[cursor] = 0;
      pits[opposite] = 0;
      captured = true;
    }
  }

  let over = false;
  if (sidePits(0).every((p) => pits[p] === 0) || sidePits(1).every((p) => pits[p] === 0)) {
    for (const p of sidePits(0)) { pits[STORE_OF[0]] += pits[p]; pits[p] = 0; }
    for (const p of sidePits(1)) { pits[STORE_OF[1]] += pits[p]; pits[p] = 0; }
    over = true;
  }

  const extra = landedInOwnStore && !over;
  return {
    pits,
    turn: over || !extra ? 1 - seat : seat,
    over,
    last: { move, seat, cursor, store: landedInOwnStore, capture: captured, extra },
  };
}

export function result(state) {
  if (!state) return null;
  const pits = state.pits;
  const pitSum = (seat) => sidePits(seat).reduce((a, p) => a + pits[p], 0);
  const s0 = pitSum(0);
  const s1 = pitSum(1);
  const finished = state.over || s0 === 0 || s1 === 0;
  if (!finished) return null;
  const totals = [pits[STORE_OF[0]] + s0, pits[STORE_OF[1]] + s1];
  if (totals[0] === totals[1]) {
    return { winners: [], summary: `Draw — ${totals[0]} seeds each.` };
  }
  const w = totals[0] > totals[1] ? 0 : 1;
  const hi = Math.max(totals[0], totals[1]);
  const lo = Math.min(totals[0], totals[1]);
  return { winners: [w], summary: `Player ${w + 1} wins ${hi} to ${lo}.` };
}

export function view(state, seat = 0) {
  const s = seat === 1 ? 1 : 0;
  return {
    seat: s,
    turn: state.turn,
    yourTurn: !state.over && state.turn === s,
    over: !!state.over,
    pitsPerSide: PITS_PER_SIDE,
    seedsPerPit: SEEDS_PER_PIT,
    yourPits: sidePits(s).map((p) => state.pits[p]),
    yourStore: state.pits[STORE_OF[s]],
    oppPits: sidePits(1 - s).map((p) => state.pits[p]),
    oppStore: state.pits[STORE_OF[1 - s]],
    last: state.last ? { ...state.last } : null,
  };
}

// One-ply heuristic with threat awareness:
// - value seeds banked into your store (weight x2),
// - bonuses for landing in your store, capturing, and earning a bonus turn,
// - penalty for the best immediate reply your opponent can make.
// Ties are broken with the rng, so a seeded rng gives a deterministic bot.
export function bot(state, rng = Math.random) {
  const moves = legal(state);
  if (moves.length === 0) throw new Error('bot called with no legal moves');
  const seat = state.turn;
  const myStore = STORE_OF[seat];
  const oppStore = STORE_OF[1 - seat];

  const scored = moves.map((m) => {
    const next = apply(state, m);
    const gain = next.pits[myStore] - state.pits[myStore];
    let score = gain * 2;
    if (next.last.store) score += 6;
    if (next.last.capture) score += 10;
    if (next.last.extra) score += 14;
    if (!next.over && next.turn !== seat) {
      // Only penalize replies the OPPONENT can actually make; a bonus turn
      // means we move again and the opponent gets no immediate reply.
      let threat = 0;
      for (const om of legal(next)) {
        const reply = apply(next, om);
        let os = reply.pits[oppStore] - next.pits[oppStore];
        if (reply.last.capture) os += 10;
        if (reply.last.extra) os += 12;
        if (os > threat) threat = os;
      }
      score -= threat * 0.75;
    }
    return { m, score };
  });

  let top = -Infinity;
  for (const c of scored) if (c.score > top) top = c.score;
  const tied = scored.filter((c) => c.score === top).map((c) => c.m);
  const pick = Math.min(tied.length - 1, Math.max(0, Math.floor(rng() * tied.length)));
  return tied[pick];
}

// ---------------------------------------------------------------------------
// Rendering (browser DOM only, never at import time). Styles are namespaced
// with .mnc- and injected once into document.head.
// ---------------------------------------------------------------------------

const STYLE_ID = 'mancala-style';

const CSS = `
.mnc-wrap { font-family: system-ui, sans-serif; color: #f3e9d2; max-width: 720px; margin: 0 auto; }
.mnc-status { margin: 8px 0; font-size: 1rem; min-height: 1.4em; }
.mnc-board {
  display: grid;
  grid-template-columns: minmax(48px, 0.8fr) repeat(6, minmax(44px, 1fr)) minmax(48px, 0.8fr);
  grid-template-rows: auto auto;
  gap: 6px;
  background: #5b3a1e;
  border: 3px solid #3c2510;
  border-radius: 14px;
  padding: 10px;
}
.mnc-store {
  grid-row: 1 / span 2;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  background: #3c2510; border-radius: 10px; padding: 8px 4px; min-height: 96px;
}
.mnc-store-opp { grid-column: 1; }
.mnc-store-you { grid-column: 8; }
.mnc-store .mnc-count { font-size: 1.4rem; font-weight: 700; }
.mnc-store .mnc-label { font-size: 0.7rem; opacity: 0.8; text-align: center; }
.mnc-pit {
  appearance: none; border: 2px solid #3c2510; border-radius: 50%;
  background: #8a5a2b; color: #f3e9d2; min-width: 44px; min-height: 44px;
  font-size: 1.1rem; font-weight: 700; cursor: pointer; padding: 8px 4px;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
}
.mnc-pit:disabled { cursor: default; opacity: 0.55; }
.mnc-pit.mnc-playable:hover, .mnc-pit.mnc-playable:focus-visible { background: #a9713a; outline: 2px solid #ffd166; }
.mnc-pit .mnc-count { line-height: 1.1; }
.mnc-pit .mnc-label { font-size: 0.6rem; font-weight: 400; opacity: 0.85; }
.mnc-row-you { grid-row: 2; }
.mnc-row-opp { grid-row: 1; }
.mnc-rules { margin-top: 10px; font-size: 0.85rem; }
.mnc-rules summary { cursor: pointer; }
@media (max-width: 480px) {
  .mnc-board { gap: 4px; padding: 6px; }
  .mnc-pit { min-width: 38px; min-height: 38px; font-size: 1rem; }
  .mnc-store .mnc-count { font-size: 1.1rem; }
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

function makePit(doc, cls, count, label, playable, move, send, onClick) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = `mnc-pit ${cls}${playable ? ' mnc-playable' : ''}`;
  const countEl = doc.createElement('span');
  countEl.className = 'mnc-count';
  countEl.textContent = String(count);
  const labelEl = doc.createElement('span');
  labelEl.className = 'mnc-label';
  labelEl.textContent = label;
  btn.appendChild(countEl);
  btn.appendChild(labelEl);
  const aria = `${label}, ${count} seed${count === 1 ? '' : 's'}${playable ? '' : ' (not playable)'}`;
  if (btn.setAttribute) btn.setAttribute('aria-label', aria);
  else btn.ariaLabel = aria;
  if (playable && typeof onClick === 'function') {
    btn.addEventListener('click', () => onClick(move));
  } else {
    btn.disabled = true;
  }
  return btn;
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

  // Reset the root for re-renders.
  if (typeof root.replaceChildren === 'function') root.replaceChildren();
  else while (root.firstChild) root.removeChild(root.firstChild);

  const playable = new Set(Array.isArray(moves) ? moves : []);
  const seat = viewState.seat === 1 ? 1 : 0;
  const wrap = doc.createElement('div');
  wrap.className = 'mnc-wrap';

  const status = doc.createElement('p');
  status.className = 'mnc-status';
  status.setAttribute && status.setAttribute('role', 'status');
  if (viewState.over) status.textContent = 'Game over — see the result.';
  else if (viewState.yourTurn) status.textContent = 'Your turn — pick one of your pits.';
  else status.textContent = 'Waiting for the opponent…';
  wrap.appendChild(status);

  const board = doc.createElement('div');
  board.className = 'mnc-board';
  board.setAttribute && board.setAttribute('aria-label', 'Mancala board');

  // Opponent store (left edge from your view).
  const oppStoreEl = doc.createElement('div');
  oppStoreEl.className = 'mnc-store mnc-store-opp';
  const oppCount = doc.createElement('span');
  oppCount.className = 'mnc-count';
  oppCount.textContent = String(viewState.oppStore);
  const oppLabel = doc.createElement('span');
  oppLabel.className = 'mnc-label';
  oppLabel.textContent = 'Opponent store';
  oppStoreEl.appendChild(oppCount);
  oppStoreEl.appendChild(oppLabel);
  oppStoreEl.setAttribute && oppStoreEl.setAttribute(
    'aria-label', `Opponent store, ${viewState.oppStore} seeds`);
  board.appendChild(oppStoreEl);

  // Opponent pits: their pit j renders at column 2 + (5 - j) so sowing
  // direction visually continues counter-clockwise around the board.
  for (let j = 0; j < PITS_PER_SIDE; j++) {
    const col = 2 + (PITS_PER_SIDE - 1 - j);
    const cell = makePit(
      doc, 'mnc-row-opp', viewState.oppPits[j], `Opponent pit ${j + 1}`,
      false, null, null, null,
    );
    cell.style.gridColumn = String(col);
    board.appendChild(cell);
  }

  // Your store (right edge).
  const youStoreEl = doc.createElement('div');
  youStoreEl.className = 'mnc-store mnc-store-you';
  const youCount = doc.createElement('span');
  youCount.className = 'mnc-count';
  youCount.textContent = String(viewState.yourStore);
  const youLabel = doc.createElement('span');
  youLabel.className = 'mnc-label';
  youLabel.textContent = 'Your store';
  youStoreEl.appendChild(youCount);
  youStoreEl.appendChild(youLabel);
  youStoreEl.setAttribute && youStoreEl.setAttribute(
    'aria-label', `Your store, ${viewState.yourStore} seeds`);
  board.appendChild(youStoreEl);

  // Your pits: pit i renders at column 2 + i. Absolute move index depends on seat.
  for (let i = 0; i < PITS_PER_SIDE; i++) {
    const absMove = seat === 0 ? i : 7 + i;
    const isPlayable = viewState.yourTurn && playable.has(absMove) && viewState.yourPits[i] > 0;
    const cell = makePit(
      doc, 'mnc-row-you', viewState.yourPits[i], `Your pit ${i + 1}`,
      isPlayable, absMove, send, (move) => { if (typeof send === 'function') send(move); },
    );
    cell.style.gridColumn = String(2 + i);
    board.appendChild(cell);
  }

  wrap.appendChild(board);

  const rulesEl = doc.createElement('details');
  rulesEl.className = 'mnc-rules';
  const sumEl = doc.createElement('summary');
  sumEl.textContent = 'Rules';
  const rulesText = doc.createElement('p');
  rulesText.textContent = rules;
  rulesEl.appendChild(sumEl);
  rulesEl.appendChild(rulesText);
  wrap.appendChild(rulesEl);

  root.appendChild(wrap);
}