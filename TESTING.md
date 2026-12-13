# Table Sixteen — QA Guide

This directory (`qa/`) holds the independent acceptance suite for the Table
Sixteen hub. It is black-box: it spawns servers as child processes and imports
game modules only through the public game-module contract. It never edits
implementation files.

## Running the automated suite

From the repository root (after integration) or from this worktree root:

```sh
node --test qa/*.test.mjs
```

Requirements: Node 24+, no dependencies, no network. Each run starts an
**ephemeral server on a free loopback port** and shuts it down afterwards.

### How the suite finds a server

1. If `<repo>/server.mjs` exists (integration mode), it is spawned and all
   lifecycle tests run against the real implementation.
2. Otherwise the suite falls back to `qa/fixture/server.mjs`, a minimal
   in-memory **test double** of the shared contract plus one fixture game
   (`qa-fixture`, "Stones"). This mode exists so the acceptance harness is
   self-verifiable before peers' code lands. A `[qa]` diagnostic is printed on
   stderr whenever fixture mode is used. The fixture is committed on purpose
   (it is permanent test infrastructure, not a temporary artifact).

Game discovery works the same way: `public/games/*.mjs` first, fixture game
second. **All real games are discovered dynamically**, so new games are covered
automatically with no suite changes.

## What is covered automatically

`qa/server-acceptance.test.mjs` (multiplayer lifecycle over real HTTP):

- Game catalog shape (`id`, `name`, `min`, `max`), unknown-route `{error}` 4xx.
- Invalid table creation rejected (unknown game, empty name, bad `max`),
  oversized JSON bodies rejected.
- Create/join returns `{id, token}`; tokens distinct and long (unguessable).
- Snapshot shape: `id, game, max, phase, players[{name,bot}], you, host,
  version, view, moves, result`; `you`/`host` zero-based; per-seat isolation.
- Credential isolation: tokens never appear in the public table list or in
  other seats' snapshots; missing/garbage tokens rejected.
- Public list exposes occupied `seats` count but no views/moves/tokens.
- **Full-table race**: `max-1` concurrent joins all succeed with unique
  credentials; joining a full table is rejected.
- Start rules: below `min` rejected, non-host and unauthenticated start
  rejected.
- Move rules: illegal move, stale `version`, missing `version`, out-of-turn
  seat, and wrong-token moves all rejected with `{error}` 4xx; a legal move
  succeeds, bumps `version`, and hands `moves` to the next seat.
- **Concurrent same-version move race**: exactly one of two simultaneous
  submissions wins.
- **AI**: a bot seat takes its scheduled turn without any client action.
- Play to completion, result shape (`winners` array, `summary` string),
  **rematch** resets to `waiting`, non-host rematch and rematch-while-waiting
  rejected.
- Hidden-information hygiene: no tokens in snapshots or public data; views are
  JSON-safe and deterministic per seat.

`qa/games-acceptance.test.mjs` (game module contract, per discovered game):

- Import succeeds headlessly (no DOM access at import time).
- Exports: `id` (equals the role filename), `name`, `min`, `max`, `create`,
  `legal`, `apply`, `result`, `view`, `bot`, `render`.
- **Seeded bot tournaments** (seeds 1 and 7) at `n = min` seats:
  - `state.turn` numeric and a valid seat.
  - `legal` returns distinct JSON moves.
  - `bot` always returns a legal move.
  - `apply` returns a NEW state and does not mutate the input (input passed
    deep-frozen; JSON compared before/after).
  - **Finite progress**: a result is reached within 3000 moves.
  - Result shape: `winners` distinct in-range seats (empty allowed for draws),
    `summary` string.
  - **Determinism**: identical seed replays produce an identical trace.
- `view` is seat-scoped, JSON-round-trippable, deterministic, token-free.
- `render` exported with the `render(root, view, moves, send)` shape.

## Manual browser checklist

Automated tests cannot verify DOM behaviour, accessibility, or cross-window
play. Perform these in two real browser windows against `node server.mjs`:

1. **Two guests play together**: window A hosts a table, window B joins as a
   different guest name; both see the same board via 1-second polling; each
   can make only their own moves.
2. **Solo table with bots**: host one table, add bots to empty seats, start,
   and confirm bots play autonomously on a sensible schedule.
3. **Rematch**: finish a game, confirm the result screen, host rematches,
   both players return to a waiting table and can play again.
4. **Reconnect / refresh recovery**: refresh a playing window; the session is
   recovered via `sessionStorage` and polling resumes without losing the seat.
5. **Keyboard-only play**: play a full game using only Tab/Enter/Space; every
   control is reachable, focus is visible, and turn/state changes are
   announced or at least legible without a mouse.
6. **Small screen**: at ~375px width the board, move controls, and lobby are
   usable and tappable (moves usable on mobile).
7. **Error surfacing**: join a full table, make an out-of-turn move, and use a
   stale tab; the UI shows the server's `{error}` message instead of breaking.
8. **Privacy spot-check**: open devtools, confirm no opponent hands/decks or
   seat tokens appear in any `/api/tables*` response for hidden-information
   games (e.g. holdem, hearts).
9. **Lobby hygiene**: leaving a table via `onLeave` stops lobby polling; the
   public table browser updates seat counts live.

## Known gaps / honesty notes

- **Fixture mode is not the product.** Pre-integration runs exercise the QA
  harness against `qa/fixture/`, not real peers. Treat pre-integration green
  as "suite works", not "server works".
- **Hidden-information depth.** Generic tests prove tokens/views hygiene and
  view determinism, but game-specific secret leakage (e.g. hole cards in a
  poker view) needs the holdem/hearts manual check (item 8) or per-game tests
  owned by those game workers.
- **Bot quality** is only checked for legality, determinism, and finite
  progress — not strategic strength.
- **`render` is only contract-checked headlessly**; actual DOM/a11y behaviour
  is manual checklist items 5–6.
- The concurrent-move race assertion assumes the server serializes same-seat
  submissions; a server that accepts both would fail the suite by design.
- Timings (bot delay, poll windows) are tuned for loopback speed; on very slow
  machines the AI test's 6s window may need raising.
