# Table Sixteen

Play 16 board and card games in your browser. Join a waiting table, host a game with friends, or fill empty seats with computer players. No account is required. Texas Hold’em uses fictional chips.

[Browse the screenshot gallery for all 16 games](GALLERY.md)

<img src="docs/screenshots/chess.png" width="460" alt="Chess after four moves each, with White’s b1 knight selected and the legal moves to a3 and c3 highlighted">

## Play locally

With Node.js 24 installed, run `node server.mjs` and open [the game hall](http://127.0.0.1:4173/). To play both sides locally, open a second browser window in private mode and join the same table.

## Qwen 4 benchmark

The original run used 16 parallel workers to build 12 games, the server, lobby, game runtime and acceptance tests. Backgammon, Go, Ludo and Spades were added in a later run.

[![Aggregate decode throughput and active requests over 14 minutes 36 seconds. Throughput peaked at 2,434.9 tokens per second with 15 active slots.](docs/benchmark.png)](docs/benchmark.png)

The chart covers the original implementation phase. The ticks mark each worker’s final commit. Integration and repairs followed.

[Benchmark report](BENCHMARK.md) · [Raw Basalt samples](basalt-slots.csv)

## Original implementation brief

### Parallel work
Sixteen independent Pi-Base-Local conversations use the same starting commit on Abacus. Each owns its listed files in a separate git worktree, branch bench/ROLE. Implement, test and commit locally. No network, external services, dependency installation, pushing, merging, changing other branches or delegating further. Use Node 24, built-ins and plain browser ES modules. No framework, bundler or package.json needed. Use relative paths. Each worker writes tests under tests/ROLE.test.mjs using node:test. Run node --test tests/ROLE.test.mjs. Teammates' files will be absent until integration. Use fixtures if needed. Keep temporary fixtures out of commits. Describe incomplete features honestly.

### Shared contract
Run node server.mjs on loopback, PORT default 4173. Static public/ served at /. JSON endpoints with errors {error} and HTTP 4xx. GET /api/games returns [{id,name,min,max}], GET /api/tables returns [{id,game,hostName,seats,max,phase}] where seats is occupied count. POST /api/tables {game,name,max} and POST /api/tables/:id/join {name} return {id,token}. Other table operations use Authorization Bearer token. GET /api/tables/:id returns {id,game,max,phase,players:[{name,bot}],you,host,version,view,moves,result}. you and host are zero-based seat numbers. phase waiting|playing|finished. POST /api/tables/:id/bot or /start or /rematch with {} for host, /move with {version,move} for active seat. Return same snapshot. Start explicitly when at least min occupied. Reject invalid, stale and unauthorized actions server-side. No private hands, deck or tokens in public data. Poll every second. All JSON serializable.

Every game owns only public/games/ID.mjs and its test. Named exports id (exact ROLE), name, min, max, create(n,rng=Math.random) returns state with numeric state.turn, legal(state) returns array of distinct JSON moves for current player, apply(state,move) returns NEW state, result(state) returns null or {winners:[seat,...],summary:string} (empty array for draw), view(state,seat) returns safe JSON, bot(state,rng=Math.random) returns one legal move, render(root,view,moves,send) renders playable DOM into root with accessible controls calling send(move). No DOM at import time. Namespace styles. moves=[] for spectators and inactive seats. Make moves usable on mobile. No hidden information in bot choices. Bots need a meaningful heuristic and deterministic tie breaking given rng. Test legality, invalid actions, terminal scoring, and a seeded bot progression. Provide rules inline. Avoid copying commercial boards, branding or assets.

### Assignments
- server owns server.mjs and lib/. Auto-discover games by filename. Authoritative in-memory REST + safe static files, bounded JSON, unguessable seat credentials, race-safe joins and moves, rematch, scheduled AI turns with no infinite blocking. Test with fixture game.
- lobby owns public/index.html, public/lobby.mjs, public/style.css. Original responsive visual design, game catalog, guest and waiting room, public table browser, bot and start controls, refresh recovery via sessionStorage, errors, keyboard access. Import mount from ./runtime.mjs and call mount(root,{id,token,onLeave}) once on playing/finished. Stop lobby polling until onLeave().
- runtime owns public/runtime.mjs. Named mount(root,{id,token,onLeave}) handles match polling, dynamic import ./games/ID.mjs, render contract, authenticated moves, version races, accessible turn and player status, game result, rematch and return to lobby. Own scoped CSS in JS. Avoid rerender on unchanged version, clean up timers.
- qa owns qa/, TESTING.md. Build independent node --test qa/*.test.mjs acceptance suite. Start ephemeral server, check real multiplayer, credentials, full-table race, illegal/stale move rejection, AI, rematch, hidden hands. Dynamically discover all games for seeded bot tournaments and check state immutability, finite progress, legal moves, render export. Include manual browser checklist. Do not edit implementation.
- chess implements standard chess, checks, castling, promotion choices, en passant, mate and draws.
- checkers implements English 8x8 draughts, forced captures, chains and kings.
- holdem implements 2–6 seat no-limit Texas hold'em tournament, blinds, streets, folds, raises, side pots, evaluator, ties, secret hands and eliminations.
- labyrinth implements an original 2–4 player shifting maze race. Invent a distinctive mechanic, reachable goals and fair end condition.
- reversi implements 8x8 disk flipping, forced passes, scoring.
- gomoku implements freestyle five in a row on 15x15.
- mills implements Nine Men's Morris, placement, mills, removals, flying, draws.
- mancala implements two-player Kalah, sowing, captures, bonus turns, final sweep.
- hex implements Hex on 9x9 with connectivity victory and swap rule.
- hearts implements four-player Hearts, passing, following suit, breaking hearts, shooting the moon, scoring to 100.
- draughts10 implements international 10x10 draughts with majority captures and flying kings.
- cribbage implements two-player cribbage, discard, cut, pegging and show to 121.

### Integration and benchmark
A follow-up integration conversation merges server, lobby, runtime, games, then qa on main and runs node --test tests/*.test.mjs qa/*.test.mjs. Resolve integration errors in separate commits. Record first-pass failures before repairs. Human browser checks include two guest windows, one solo table, reconnect, keyboard-only play and small screen. No deployment.
Record model, commit, task, simultaneous active slots, queue depth, elapsed time, completions, per-task tests, integration failures and repairs. Report first pass separately from integrated result. Score out of 100: 12 games x5 (rules 2, bot 1, playable UI 1, tests 1), 15 multiplayer lifecycle, 10 validation/privacy, 10 UX/accessibility, 5 reproducible setup. Only award verified points. A slot count measures concurrency, not correctness.

