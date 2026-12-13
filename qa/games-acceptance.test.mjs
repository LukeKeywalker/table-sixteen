// Table Sixteen QA acceptance suite: game module contract.
// Dynamically discovers every game under public/games/*.mjs (real
// implementation) or falls back to the bundled fixture game so the suite is
// self-verifiable before integration. Never edits peer code; it only imports
// game modules through the public game-module contract.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, test } from 'node:test';
import { QA_DIR, REPO_ROOT, deepFreeze, mulberry32 } from './helpers.mjs';

const MOVE_CAP = 3000; // finite-progress bound for bot tournaments
const SEEDS = [1, 7];

function discoverGameDirs() {
  const candidates = [
    path.join(REPO_ROOT, 'public', 'games'),
    path.join(QA_DIR, 'fixture', 'public', 'games'),
  ];
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort();
    if (files.length > 0) return { dir, files };
  }
  return null;
}

const discovered = discoverGameDirs();

// Import every discovered module up front: a module that touches the DOM (or
// otherwise crashes) at import time fails here, which is itself a contract
// violation ("No DOM at import time").
const loaded = [];
if (discovered) {
  if (discovered.dir.startsWith(QA_DIR)) {
    console.error('[qa] no real games found; contract checks run against the qa fixture game');
  }
  for (const file of discovered.files) {
    const fileAbs = path.join(discovered.dir, file);
    try {
      const mod = await import(pathToFileURL(fileAbs).href);
      loaded.push({ file, mod });
    } catch (err) {
      loaded.push({ file, error: err });
    }
  }
}

describe('game module contract', () => {
  test('at least one game module is discoverable', () => {
    assert.ok(discovered, 'no public/games/*.mjs found (neither real nor fixture)');
    assert.ok(loaded.length > 0, 'no game modules loaded');
  });

  for (const { file, mod, error } of loaded) {
    if (error) {
      test(`game: ${file} imports cleanly`, () => {
        assert.fail(`${file}: import failed (modules must not touch the DOM or crash at import time): ${error.message}`);
      });
      continue;
    }

    describe(`game: ${file}`, () => {
      test('exports the full game contract', () => {
        assert.equal(typeof mod.id, 'string', 'id export');
        assert.equal(typeof mod.name, 'string', 'name export');
        assert.ok(Number.isInteger(mod.min) && Number.isInteger(mod.max), 'min/max integers');
        assert.ok(mod.min >= 1 && mod.min <= mod.max, 'min <= max');
        for (const fn of ['create', 'legal', 'apply', 'result', 'view', 'bot', 'render']) {
          assert.equal(typeof mod[fn], 'function', `${fn} export`);
        }
        // id must match the role-derived filename.
        assert.equal(mod.id, path.basename(file, '.mjs'), 'id must equal the file role name');
      });

      for (const seed of SEEDS) {
        test(`seeded bot tournament (seed ${seed}) is legal, immutable, and finite`, async () => {
          const rng = mulberry32(seed);
          const n = mod.min; // every game must support its minimum seat count
          let state = mod.create(n, rng);
          assert.ok(state && typeof state === 'object', 'create returns a state object');
          assert.equal(typeof state.turn, 'number', 'state.turn must be numeric');
          assert.ok(Number.isInteger(state.turn) && state.turn >= 0 && state.turn < n, 'turn is a valid seat');

          const trace = [];
          let result = null;
          let steps = 0;
          for (; steps < MOVE_CAP; steps += 1) {
            result = mod.result(state);
            if (result) break;

            const moves = mod.legal(state);
            assert.ok(Array.isArray(moves), 'legal returns an array');
            const keys = moves.map((m) => JSON.stringify(m));
            assert.equal(new Set(keys).size, keys.length, 'legal moves must be distinct');

            const move = mod.bot(state, mulberry32(seed * 1000 + steps));
            assert.ok(
              keys.includes(JSON.stringify(move)),
              `bot move ${JSON.stringify(move)} is not among legal moves at step ${steps}`,
            );

            const before = JSON.stringify(state);
            const frozen = deepFreeze(structuredClone(state));
            let next;
            try {
              next = mod.apply(frozen, move);
            } catch (err) {
              assert.fail(`apply threw on a legal move at step ${steps}: ${err.message}`);
            }
            assert.notEqual(next, frozen, 'apply must return a NEW state');
            assert.equal(JSON.stringify(state), before, 'apply must not mutate the input state');
            trace.push(JSON.stringify(next));
            state = next;
          }

          assert.ok(result, `game did not reach a result within ${MOVE_CAP} moves (seed ${seed})`);
          assert.ok(Array.isArray(result.winners), 'result.winners must be an array');
          assert.equal(typeof result.summary, 'string', 'result.summary must be a string');
          for (const w of result.winners) {
            assert.ok(Number.isInteger(w) && w >= 0 && w < n, `winner seat ${w} out of range`);
          }
          assert.equal(new Set(result.winners).size, result.winners.length, 'winners must be distinct');

          // Determinism: replaying the same seed must produce the same trace.
          const rng2 = mulberry32(seed);
          let state2 = mod.create(n, rng2);
          const trace2 = [];
          let done2 = false;
          for (let step = 0; step < MOVE_CAP && !done2; step += 1) {
            if (mod.result(state2)) {
              done2 = true;
              break;
            }
            const move = mod.bot(state2, mulberry32(seed * 1000 + step));
            state2 = mod.apply(state2, move);
            trace2.push(JSON.stringify(state2));
          }
          assert.deepEqual(trace2, trace, `bot play must be deterministic given the rng (seed ${seed})`);
        });
      }

      test('views are safe JSON, seat-scoped, and stable', () => {
        const state = mod.create(mod.min, mulberry32(42));
        const v0 = mod.view(state, 0);
        assert.deepEqual(JSON.parse(JSON.stringify(v0)), v0, 'view must round-trip through JSON');
        if (mod.min > 1) {
          const v1 = mod.view(state, 1);
          assert.deepEqual(JSON.parse(JSON.stringify(v1)), v1, 'view for seat 1 must round-trip');
        }
        assert.equal(JSON.stringify(mod.view(state, 0)), JSON.stringify(v0), 'view must be deterministic');
        assert.ok(!/token/i.test(JSON.stringify(v0)), 'view must not carry tokens');
      });

      test('render is exported with the render(root, view, moves, send) shape', () => {
        assert.equal(typeof mod.render, 'function');
        assert.ok(mod.render.length >= 3, 'render must accept at least (root, view, moves)');
        // The successful import above already proves no DOM access at import time.
      });
    });
  }
});
