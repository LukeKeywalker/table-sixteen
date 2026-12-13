// Game auto-discovery for Table Sixteen.
//
// Games live in public/games/ID.mjs. Each module must export:
//   id (string, must equal the file stem), name (string),
//   min, max (integers), and functions
//   create, legal, apply, result, view, bot, render.
//
// Broken or non-conforming modules are skipped with a warning so one bad
// game file can never take the whole server down.

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REQUIRED_FUNCTIONS = ['create', 'legal', 'apply', 'result', 'view', 'bot', 'render'];

function validateGame(id, mod) {
  if (!mod || typeof mod !== 'object') return null;
  if (mod.id !== id) return null;
  if (typeof mod.name !== 'string' || mod.name.trim() === '') return null;
  if (!Number.isInteger(mod.min) || !Number.isInteger(mod.max)) return null;
  if (mod.min < 1 || mod.max < mod.min) return null;
  for (const key of REQUIRED_FUNCTIONS) {
    if (typeof mod[key] !== 'function') return null;
  }
  return { id, name: mod.name, min: mod.min, max: mod.max, mod };
}

/**
 * Scan `gamesDir` for *.mjs game modules and import the valid ones.
 * Returns a Map keyed by game id. Never throws.
 */
export async function discoverGames(gamesDir, log = console) {
  const games = new Map();
  let entries = [];
  try {
    entries = await readdir(gamesDir);
  } catch {
    log.warn(`[games] no games directory at ${gamesDir}`);
    return games;
  }
  const files = entries.filter((f) => f.endsWith('.mjs')).sort();
  for (const file of files) {
    const id = file.slice(0, -'.mjs'.length);
    try {
      const mod = await import(pathToFileURL(path.join(gamesDir, file)).href);
      const game = validateGame(id, mod);
      if (game) games.set(id, game);
      else log.warn(`[games] skipped ${file}: missing or invalid exports`);
    } catch (err) {
      log.warn(`[games] skipped ${file}: ${err && err.message ? err.message : err}`);
    }
  }
  return games;
}

export function listGames(games) {
  return [...games.values()].map(({ id, name, min, max }) => ({ id, name, min, max }));
}