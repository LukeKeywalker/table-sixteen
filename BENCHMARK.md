# Table Sixteen — Integration & Benchmark Record

## Setup
- Node: v24.22.3 (`~/.nvm/versions/node/v24.22.3/bin`)
- Workspace: /home/user/Projects/table-sixteen
- Base commit: `69d5642` (Define Table Sixteen game contracts and parallel benchmark)
- Integration start: main @ `69d5642`; 16 `bench/*` branches merged with `--no-ff`, all merges clean (disjoint file ownership).

## Merge record (main)
| branch | merge commit |
|---|---|
| bench/server | b18e36e |
| bench/runtime | 74c43be |
| bench/lobby | ef1edaa |
| bench/qa | 9ea6cb4 |
| bench/chess | 3812ad7 |
| bench/checkers | b223e72 |
| bench/reversi | 02cfb17 |
| bench/gomoku | d0ef264 |
| bench/mills | a021644 |
| bench/mancala | 3e857bc |
| bench/hex | 8774366 |
| bench/hearts | 1ad4707 |
| bench/draughts10 | 96e8a94 |
| bench/cribbage | fe83b98 |
| bench/labyrinth | 263da4b |
| bench/holdem | 8252494 |

Final integration (all-merged) commit at first test run: `8252494`.

## First pass (before repairs)
Command: `timeout 600 node --test tests/*.test.mjs qa/*.test.mjs`
Result: **exit 1 — 331 pass, 13 fail** (14 ✖ lines incl. the summary header).

Failures, by cause:
1. **qa/server-acceptance (8 tests)** — `create table failed: 201 !== 200`. Server returned
   HTTP 201 on `POST /api/tables` and `/join`; the QA acceptance suite (the referee)
   expects 200 with `{id,token}`. Affected: join/snapshot/credential isolation,
   start rules, illegal/stale/unauthorized moves, public table list, full-table race,
   AI scheduled turns, play-to-completion+rematch, hidden-information checks.
   (Server's own unit tests asserted 201 — internal contract conflict between modules.)
2. **qa/games-acceptance — mills seeded tournaments (seed 1, seed 7)** — `DataCloneError`:
   `mills.create()` stored the `rng` function inside `state`, violating the
   JSON-serializable-state contract (`structuredClone` fails).
3. **qa/games-acceptance — labyrinth "views are safe JSON..."** — view JSON contained the
   key `tokens`, tripping the QA privacy check `/token/i` ("view must not carry tokens").
4. **qa/games-acceptance — "game module contract" parent** — aggregate of 2 and 3.

Not failures but noted: chess QA tournaments take ~60 s (weak bot, long games) — slow but
passing; kept as a known limitation.

## Repairs (separate commits, after first pass)
_(filled in below as commits land)_

## Final result
_(filled in after repairs)_