// QA fixture game: "Stones" — a tiny deterministic take-away game used only to
// exercise the QA acceptance harness when real games are not present.
// Rules: on your turn take 1-3 stones from the pile; taking the last stone wins.
export const id = 'qa-fixture';
export const name = 'QA Fixture Stones';
export const min = 2;
export const max = 2;

export function create(n, rng = Math.random) {
  if (!Number.isInteger(n) || n < min || n > max) throw new Error('bad player count');
  void rng;
  return { players: n, pile: 7, turn: 0, last: null, seq: 0 };
}

export function legal(state) {
  if (state.pile <= 0) return [];
  const out = [];
  for (let k = 1; k <= 3 && k <= state.pile; k += 1) out.push({ take: k });
  return out;
}

export function apply(state, move) {
  const ok = typeof move === 'object' && move !== null && legal(state).some((m) => m.take === move.take);
  if (!ok) throw new Error('illegal move');
  return {
    ...state,
    pile: state.pile - move.take,
    turn: (state.turn + 1) % state.players,
    last: state.turn,
    seq: state.seq + 1,
  };
}

export function result(state) {
  if (state.pile > 0) return null;
  return { winners: [state.last], summary: `Seat ${state.last} took the last stone and wins.` };
}

export function view(state, seat) {
  return { pile: state.pile, turn: state.turn, you: seat, seq: state.seq };
}

export function bot(state, rng = Math.random) {
  void rng;
  if (state.pile <= 3) return { take: state.pile }; // finish the job
  return { take: ((state.pile - 1) % 3) + 1 }; // deterministic heuristic
}

export function render(root, view, moves, send) {
  root.textContent = `Pile: ${view.pile}. Turn: seat ${view.turn}.`;
  for (const m of moves) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = `Take ${m.take}`;
    btn.addEventListener('click', () => send(m));
    root.append(btn);
  }
}
