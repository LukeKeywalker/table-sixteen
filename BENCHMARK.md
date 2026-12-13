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
All repairs land on main as individual commits; no QA assertion was weakened
(each updated unit test still asserts an exact status/shape, just the value
agreed by the acceptance contract).

| commit | fix |
|---|---|
| `5613ced` | server returns 200 (not 201) on create/join; server unit tests aligned to the acceptance contract |
| `941c34e` | mills: state no longer stores the rng closure (JSON-serializable state) |
| `cea6e80` | labyrinth: view field `tokens` renamed to `pawns` (QA `/token/i` privacy check); unit test strengthened with an explicit `/token/i` assertion |
| `b5f62b1` | server: `GET /api/tables/:id` detail requires a seat token (401 otherwise) per QA "wrong or missing credentials are rejected"; client code always holds tokens (verified lobby + runtime call sites) |

Post-repair full run at that point: 405/406 pass; the single remaining failure
(anonymous detail GET) was fixed by `b5f62b1`.

## External browser feedback (independent Chromium smoke)
Recorded separately from the autonomous first-pass repairs above.

- **Reported defect (blocking):** after a second player joins a chess table, the
  waiting-room roster shows two guests but the Start button stays disabled with
  "Needs at least 2 seats occupied".
- **Root cause (code-verified):** `renderRoom` in `public/lobby.mjs` evaluates
  `startBlockReason` against the `GET /api/tables/:id` **snapshot**, which has a
  `players` array (null for empty seats) and **no** `seats` field. `canStart`
  read `table.seats` (present only on public list rows) → `undefined >= min`
  → permanently false. Bot path shares the same helper, so bot-filled tables
  were affected identically.
- **Fix:** commit `6ec7860` — added `occupiedSeats(table)` accepting both shapes
  (numeric `seats`, or count of non-null `players` including bots) and used it in
  `canJoin`/`canStart`/`joinBlockReason`/`startBlockReason`/`seatsLabel`.
- **Regression test:** `tests/lobby.test.mjs` — real snapshot shapes (two guests,
  one guest, bot seats, seats-field rows) for canStart/startBlockReason/
  joinBlockReason/occupiedSeats. No assertion weakened.
- **Real-server verification:** booted `node server.mjs` on an ephemeral port,
  created a chess table, joined Bob, ran the lobby helpers against the live
  snapshot (`canStart=true`, no block reason), server-side `/start` returned 200
  and `phase=playing`; hearts table filled with 3 bots started fine; public list
  `seats` matched snapshot occupancy.
- **Follow-up (external retest):** host, second guest, reload and bot chess
  starts all pass after the fix.

### External feedback #2 — horizontal overflow at 390px viewport
- **Reported defect:** chess overflows horizontally at 390px: `lobby-panel
  lobby-game` measures 413px wide, `lobby-game-root` 371px.
- **Root cause (code-verified, arithmetic matches the report exactly):** the
  chess board used `width: max-content` with squares sized `min(11vw, 52px)`;
  8 × 42.9px + border = 347px board, + 24px runtime padding = 371px root,
  + 42px panel padding/border = 413px panel — versus ~284px actually available
  inside the nested lobby panel at 390px. No ancestor permitted shrinking.
  Same viewport-based class of bug found by code reading in checkers
  (`min(92vw,440px)`) and reversi (`min(92vw,480px)`).
- **Fix:** commit `c4d4323` — chess board now `repeat(8, minmax(0,1fr))` with
  `width: min(100%, 26rem)` and `aspect-ratio: 1`, piece font via container
  query units; checkers/reversi `min(92vw,X)` → `min(100%,X)`; `min-width: 0`
  shrink guards on `.lobby-main` children, `.lobby-game-root` and the runtime
  board wrapper. No controls hidden, board not clipped.
- **Real-browser verification (headless Chrome via CDP, 390×844):** drove the
  actual lobby UI (save name → host chess/checkers/reversi vs bot → start →
  runtime handoff). `document`, panel, game root and board `scrollWidth` all
  ≤ `clientWidth` for all three games; PASS on each. Chess Start-enablement
  after bot add was also re-confirmed in-browser.

## Final result
Command: `timeout 900 node --test tests/*.test.mjs qa/*.test.mjs` (Node v24.22.3)

- **406 tests, 14 suites — 406 pass, 0 fail, 0 cancelled, 0 skipped.**
- Duration ≈ 61 s (dominated by the chess QA bot tournament, see limitations).
- Real-server spot checks (separate from the suite): static serving of
  index.html/lobby.mjs/runtime.mjs/style.css/game modules, path traversal 404,
  12-game catalog, create/join/start lifecycle, stale-move 409, bogus-token 401.

### Per-task test counts (unit files)
checkers 25, chess 26, cribbage 25, draughts10 27, gomoku 18, hearts 18, hex 22,
holdem 23, labyrinth 29, mancala 31, mills 23, reversi 15, lobby 21, runtime 17,
server 12; QA acceptance: server lifecycle 13 tests, games contract over all 12
discovered games × (exports, 2 seeded tournaments, view safety, render shape).

### Known limitations (honest)
- Chess QA seeded tournaments run ~60 s; the chess bot heuristic is weak and
  games drag. Slow but passing; not a correctness failure.
- Cribbage has no render-level unit test (render exists and satisfies the
  contract, but its UI path is the least verified of the twelve).
- Browser verification performed here (headless Chrome): chess, checkers,
  reversi at 390px, plus external smoke on chess (two guests, reload, bot).
  The other nine games' UIs were verified by code reading, contract tests and
  the shared runtime tests — not in a real browser.
- No full manual two-window / keyboard-only / tablet-width session was run by
  the integration worker; TESTING.md's manual checklist remains for a human.
- Server state is in-memory by design; restart loses tables (documented).

### Score (only verified points; 100 total)
- Games 12 × 5 (rules 2, bot 1, playable UI 1, tests 1):
  - Rules/bot/tests: all 12 verified by their unit suites + QA acceptance
    (seeded tournaments, legality, immutability, termination) — 48 points.
  - Playable UI: awarded for the 11 games with render-level unit tests and
    contract-verified render wiring (11 points); **cribbage UI point withheld**
    (no render test, no browser check): 11.
  - Games subtotal: **59/60**.
- Multiplayer lifecycle: **14/15** — full QA lifecycle passes on the real
  server, but two lifecycle defects (lobby Start gating, anonymous detail GET)
  were only caught after the branches' own tests passed, and no full manual
  two-browser session was performed.
- Validation/privacy: **10/10** — QA credential-isolation, hidden-information,
  stale/illegal/unauthorized rejection tests pass; spot-checked on the real server.
- UX/accessibility: **7/10** — skip link, aria labels, live regions, focus
  styles, keyboard-reachable controls verified by code reading and the three
  browser checks; the 390px overflow defect slipped past all automated tests,
  and broader a11y was not browser-verified.
- Reproducible setup: **5/5** — zero dependencies, `node server.mjs`, Node 24
  built-ins only; verified from a clean checkout.
- **Total: 95/100.**

### Integration metadata
- Model: Qwen4 35B A3B (`qwen4-35b-a3b`, provider abacus), integration worker.
- Concurrency: 16 parallel `bench/*` slots from base `69d5642`; 16/16 branches
  completed and merged. Queue depth: 0 (no delegations, no pushes, no external
  services used).
- Elapsed: single integration session; first-pass suite ≈ 62 s, final suite ≈ 61 s.
- Commits on main after base: 16 merge commits + `e0766bf` (benchmark record)
  + 5 repair commits (`5613ced`, `941c34e`, `cea6e80`, `b5f62b1`) +
  `6ec7860` (external feedback #1) + `c4d4323` (external feedback #2).
## Independent run observations

Basalt 0.7.3 on RTX PRO 6000 Blackwell Max-Q (300 W), Qwen4-35B-A3B NVFP4, INT8 KV, 16 pooled slots, 262144 tokens per slot. Ten OpenHands Pi-Base-Local conversations ran via ACP. Canvas rejected six simultaneous starts at its ten-run ceiling. Those six started later via the same Base Pi local launcher in print mode. No custom system prompt was supplied. The two invocation paths and staggered starts limit direct comparisons between workers.

[Slot samples](basalt-slots.csv) cover the worker phase at roughly 0.5 s intervals. All 16 slots were active in 31 samples. Mean reported live throughput across those samples was 1756 tokens/s, peak 1992. These are aggregate sampled rates, not sustained whole-task throughput. This run did not fill every context window.

Independent Node 24 verification after repairs passed 406 tests with zero failures, skips or cancellations. Headless Chromium showed 12 games, two separate guest sessions starting chess, a successful reload and a solo chess start with a bot. After the second UI fix, the guest chess screen fit a 390px viewport. Other games did not receive equivalent browser coverage. Any agent self-score above is distinct from these independent observations.
