// Authoritative in-memory table for Table Sixteen.
//
// Node is single threaded, so every state transition here is synchronous and
// therefore race free: joins, moves, bot additions and rematches are all
// checked and applied in one step with no await in between.
//
// Seat credentials: each occupied seat gets an unguessable token
// (24 random bytes, base64url). Tokens are never included in snapshots or
// public listings; only the server maps tokens back to seats.

import { randomBytes } from 'node:crypto';

export class TableError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function newToken() {
  return randomBytes(24).toString('base64url');
}

function sameJson(a, b) {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function isLegalMove(legalMoves, move) {
  if (!Array.isArray(legalMoves)) return false;
  return legalMoves.some((candidate) => sameJson(candidate, move));
}

export class Table {
  /**
   * @param {object} opts
   * @param {string} opts.id
   * @param {object} opts.game  validated game module (id, name, min, max, create, ...)
   * @param {number} opts.max
   * @param {function} [opts.rng]       random source shared by the game and bots
   * @param {number} [opts.botDelayMs]  base delay before a bot acts
   * @param {number} [opts.maxBotMoves] safety cap on chained bot moves
   * @param {function} [opts.log]
   */
  constructor({ id, game, max, rng = Math.random, botDelayMs = 350, maxBotMoves = 10000, log = console }) {
    this.id = id;
    this.game = game;
    this.max = max;
    this.rng = rng;
    this.botDelayMs = botDelayMs;
    this.maxBotMoves = maxBotMoves;
    this.log = log;
    this.seats = new Array(max).fill(null); // { name, bot, token } | null
    this.phase = 'waiting'; // waiting | playing | finished
    this.state = null;
    this.result = null;
    this.version = 1;
    this.host = 0; // creator always takes seat 0
    this.botTimer = null;
    this.botMoves = 0;
    this.createdAt = Date.now();
  }

  occupied() {
    return this.seats.reduce((count, seat) => count + (seat ? 1 : 0), 0);
  }

  seatForToken(token) {
    if (typeof token !== 'string' || token === '') return -1;
    const index = this.seats.findIndex((seat) => seat && seat.token === token);
    return index;
  }

  requireHost(token) {
    const seat = this.seatForToken(token);
    if (seat !== this.host) throw new TableError(403, 'host credentials required');
    return seat;
  }

  addPlayer(name) {
    const seat = this.seats.indexOf(null);
    if (seat === -1) throw new TableError(409, 'table is full');
    const token = newToken();
    this.seats[seat] = { name, bot: false, token };
    this.version += 1;
    return { seat, token };
  }

  addBot(token, seat) {
    this.requireHost(token);
    if (this.phase !== 'waiting') throw new TableError(409, 'bots can only be added before start');
    let target = seat;
    if (target === undefined || target === null) {
      target = this.seats.indexOf(null);
      if (target === -1) throw new TableError(409, 'table is full');
    }
    if (!Number.isInteger(target) || target < 0 || target >= this.max) {
      throw new TableError(400, 'seat out of range');
    }
    if (this.seats[target]) throw new TableError(409, 'seat is already occupied');
    const botToken = newToken();
    this.seats[target] = { name: `Bot ${target + 1}`, bot: true, token: botToken };
    this.version += 1;
    return this.snapshot(token);
  }

  start(token) {
    this.requireHost(token);
    if (this.phase !== 'waiting') throw new TableError(409, 'table has already started');
    const n = this.occupied();
    if (n < this.game.min) throw new TableError(400, `need at least ${this.game.min} players to start`);
    try {
      this.state = this.game.create(n, this.rng);
    } catch (err) {
      throw new TableError(500, `game failed to start: ${err && err.message ? err.message : err}`);
    }
    this.phase = 'playing';
    this.result = null;
    this.version += 1;
    this.scheduleBot();
    return this.snapshot(token);
  }

  move(token, version, move) {
    if (this.phase !== 'playing') throw new TableError(409, 'table is not playing');
    const seat = this.seatForToken(token);
    if (seat === -1) throw new TableError(403, 'unknown seat credentials');
    if (!Number.isInteger(version) || version !== this.version) {
      throw new TableError(409, 'stale version, fetch the latest snapshot and retry');
    }
    if (!Number.isInteger(this.state.turn) || seat !== this.state.turn) {
      throw new TableError(403, 'not your turn');
    }
    const legalMoves = this.game.legal(this.state);
    if (!isLegalMove(legalMoves, move)) throw new TableError(400, 'illegal move');
    let next;
    try {
      next = this.game.apply(this.state, move);
    } catch (err) {
      throw new TableError(500, `move failed: ${err && err.message ? err.message : err}`);
    }
    this.state = next;
    this.version += 1;
    const result = this.safeResult(next);
    if (result) {
      this.phase = 'finished';
      this.result = result;
      this.cancelBotTimer();
    } else {
      this.scheduleBot();
    }
    return this.snapshot(token);
  }

  rematch(token) {
    this.requireHost(token);
    if (this.phase !== 'finished') throw new TableError(409, 'rematch is only available after the game finished');
    this.cancelBotTimer();
    this.phase = 'waiting';
    this.state = null;
    this.result = null;
    this.botMoves = 0;
    this.version += 1;
    // Seats, names, bot flags and tokens are kept so players can reconnect.
    return this.snapshot(token);
  }

  safeResult(state) {
    try {
      const result = this.game.result(state);
      if (result === null || result === undefined) return null;
      if (!Array.isArray(result.winners) || typeof result.summary !== 'string') {
        this.log.warn(`[table ${this.id}] malformed result from game ${this.game.id}`);
        return { winners: [], summary: String(result.summary ?? '') };
      }
      return { winners: result.winners.slice(), summary: result.summary };
    } catch (err) {
      this.log.warn(`[table ${this.id}] result() threw: ${err && err.message ? err.message : err}`);
      return null;
    }
  }

  safeView(state, seat) {
    try {
      return this.game.view(state, seat);
    } catch (err) {
      this.log.warn(`[table ${this.id}] view() threw: ${err && err.message ? err.message : err}`);
      return null;
    }
  }

  safeLegal(state) {
    try {
      const moves = this.game.legal(state);
      return Array.isArray(moves) ? moves : [];
    } catch (err) {
      this.log.warn(`[table ${this.id}] legal() threw: ${err && err.message ? err.message : err}`);
      return [];
    }
  }

  /**
   * Schedule the next bot turn with a timer so the event loop is never
   * blocked and no chain of bot moves can run away.
   */
  scheduleBot() {
    if (this.botTimer || this.phase !== 'playing' || !this.state) return;
    if (!Number.isInteger(this.state.turn)) return;
    const seat = this.seats[this.state.turn];
    if (!seat || !seat.bot) return;
    const delay = this.botDelayMs + Math.floor(this.rng() * this.botDelayMs);
    this.botTimer = setTimeout(() => {
      this.botTimer = null;
      try {
        this.botStep();
      } catch (err) {
        this.log.warn(`[table ${this.id}] bot step failed: ${err && err.message ? err.message : err}`);
      }
    }, delay);
    if (typeof this.botTimer.unref === 'function') this.botTimer.unref();
  }

  botStep() {
    if (this.phase !== 'playing' || !this.state) return;
    if (!Number.isInteger(this.state.turn)) return;
    if (!this.seats[this.state.turn] || !this.seats[this.state.turn].bot) return;
    if (this.botMoves >= this.maxBotMoves) {
      this.log.warn(`[table ${this.id}] bot move cap (${this.maxBotMoves}) reached, stopping bot chain`);
      return;
    }
    this.botMoves += 1;
    const move = this.game.bot(this.state, this.rng);
    const legalMoves = this.safeLegal(this.state);
    if (!isLegalMove(legalMoves, move)) {
      this.log.warn(`[table ${this.id}] bot produced an illegal move; halting bot chain`);
      return;
    }
    const next = this.game.apply(this.state, move);
    this.state = next;
    this.version += 1;
    const result = this.safeResult(next);
    if (result) {
      this.phase = 'finished';
      this.result = result;
      this.cancelBotTimer();
    } else {
      this.scheduleBot();
    }
  }

  cancelBotTimer() {
    if (this.botTimer) {
      clearTimeout(this.botTimer);
      this.botTimer = null;
    }
  }

  dispose() {
    this.cancelBotTimer();
  }

  /** Public row used by GET /api/tables. Never includes tokens or state. */
  listPublic() {
    return {
      id: this.id,
      game: this.game.id,
      hostName: this.seats[this.host] ? this.seats[this.host].name : '',
      seats: this.occupied(),
      max: this.max,
      phase: this.phase,
    };
  }

  /**
   * Snapshot for GET /api/tables/:id and for bot/start/move/rematch replies.
   * `token` may be null/unknown; unknown credentials degrade to a spectator
   * view instead of failing, which keeps reconnect flows simple.
   *
   * - `you` is the zero-based seat number of the credential holder, else null.
   * - `view` is game.view(state, seat) while a game exists; for spectators
   *   seat is passed as null so games can strip private information.
   * - `moves` is non-empty only for the active seat during play.
   * - `result` is set only when the table is finished.
   */
  snapshot(token) {
    const seat = this.seatForToken(token);
    const seated = seat >= 0;
    const view = this.state ? this.safeView(this.state, seated ? seat : null) : null;
    const moves =
      this.phase === 'playing' && seated && Number.isInteger(this.state.turn) && seat === this.state.turn
        ? this.safeLegal(this.state)
        : [];
    return {
      id: this.id,
      game: this.game.id,
      max: this.max,
      phase: this.phase,
      players: this.seats.map((s) => (s ? { name: s.name, bot: s.bot } : null)),
      you: seated ? seat : null,
      host: this.host,
      version: this.version,
      view,
      moves,
      result: this.phase === 'finished' ? this.result : null,
    };
  }
}