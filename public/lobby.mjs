// Table Sixteen lobby client.
//
// Pure helpers are exported so `node --test tests/lobby.test.mjs` can import
// this module without a DOM. DOM wiring only happens inside init(), which is
// guarded so importing this file under Node is side-effect free.

export const STORAGE_KEY_NAME = 'table16.guestName';
export const STORAGE_KEY_TABLE = 'table16.table';
export const POLL_MS = 1000;
export const NAME_MAX = 24;

/* ------------------------------------------------------------------ */
/* Pure helpers (no DOM, no globals)                                   */
/* ------------------------------------------------------------------ */

/** Parse JSON defensively; returns fallback for malformed or empty input. */
export function safeParse(raw, fallback = null) {
  if (typeof raw !== 'string' || raw.trim() === '') return fallback;
  try {
    const value = JSON.parse(raw);
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

/** Normalize a guest name: trim, collapse whitespace, clamp length. */
export function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
}

/** Validate a stored table record {id, token}; returns null when unusable. */
export function storedTable(raw) {
  const value = typeof raw === 'string' ? safeParse(raw) : raw;
  if (!value || typeof value !== 'object') return null;
  if (typeof value.id !== 'string' || value.id === '') return null;
  if (typeof value.token !== 'string' || value.token === '') return null;
  return { id: value.id, token: value.token };
}

/** Human label for one seat entry {name, bot}. */
export function playerLabel(player) {
  if (!player || typeof player.name !== 'string') return 'Unknown';
  return player.bot ? `${player.name} (computer)` : player.name;
}

/** Table name for display; falls back to the raw game id. */
export function gameLabel(gameId, games) {
  const found = Array.isArray(games) ? games.find((g) => g && g.id === gameId) : null;
  return found ? found.name : gameId;
}

/**
 * Occupied seat count for a table-like object.
 * Public list rows carry `seats`; snapshot objects (GET /api/tables/:id) do
 * not — they carry `players` with null for empty seats. Accept both so the
 * waiting room can evaluate start/join rules from its snapshot.
 */
export function occupiedSeats(table) {
  if (!table) return 0;
  if (typeof table.seats === 'number') return table.seats;
  if (Array.isArray(table.players)) {
    return table.players.filter((p) => p !== null && p !== undefined).length;
  }
  return 0;
}

/** "3/4 seats" style summary for a public table row. */
export function seatsLabel(table) {
  return `${occupiedSeats(table)}/${table.max} seats`;
}

/** A table may be joined while waiting and not full. */
export function canJoin(table) {
  return !!table && table.phase === 'waiting' && occupiedSeats(table) < table.max;
}

/** Start requires enough occupied seats for the game's minimum. */
export function canStart(table, game) {
  if (!table || table.phase !== 'waiting') return false;
  const min = game && typeof game.min === 'number' ? game.min : 2;
  return occupiedSeats(table) >= min;
}

/** Reason a join is refused, or null when joinable. */
export function joinBlockReason(table) {
  if (!table) return 'Unknown table';
  if (table.phase !== 'waiting') return 'Game already in progress';
  if (occupiedSeats(table) >= table.max) return 'Table is full';
  return null;
}

/** Reason start is refused for a host, or null when allowed. */
export function startBlockReason(table, game) {
  if (!table) return 'Unknown table';
  if (table.phase !== 'waiting') return 'Game already started';
  if (!canStart(table, game)) {
    const min = game && typeof game.min === 'number' ? game.min : 2;
    return `Needs at least ${min} seat${min === 1 ? '' : 's'} occupied`;
  }
  return null;
}

/** Roster strings for a waiting-room snapshot. */
export function roster(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.players)) return [];
  return snapshot.players.map((p, i) => {
    const bits = [playerLabel(p)];
    if (i === snapshot.host) bits.push('host');
    if (i === snapshot.you) bits.push('you');
    return bits.join(', ');
  });
}

/** Max seat options allowed by a game definition. */
export function seatOptions(game) {
  if (!game || typeof game.min !== 'number' || typeof game.max !== 'number') return [];
  const options = [];
  for (let n = game.min; n <= game.max; n += 1) options.push(n);
  return options;
}

/* ------------------------------------------------------------------ */
/* Fetch wrapper                                                       */
/* ------------------------------------------------------------------ */

/**
 * JSON fetch helper. Never throws. Resolves to
 * {ok:true, status, data} or {ok:false, status, error} where error is a
 * human-readable string derived from the server's {error} payload.
 */
export async function api(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, error: 'Cannot reach the game server.' };
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg =
      data && typeof data.error === 'string' && data.error !== ''
        ? data.error
        : `Request failed (HTTP ${res.status}).`;
    return { ok: false, status: res.status, error: msg };
  }
  return { ok: true, status: res.status, data };
}

/* ------------------------------------------------------------------ */
/* DOM wiring (browser only)                                           */
/* ------------------------------------------------------------------ */

function init() {
  const $ = (id) => document.getElementById(id);

  const el = {
    status: $('lobby-status'),
    guestForm: $('lobby-guest-form'),
    guestName: $('lobby-guest-name'),
    gameList: $('lobby-game-list'),
    hostForm: $('lobby-host-form'),
    hostGame: $('lobby-host-game'),
    hostMax: $('lobby-host-max'),
    tableList: $('lobby-table-list'),
    tableEmpty: $('lobby-table-empty'),
    browserRefresh: $('lobby-browser-refresh'),
    guestSection: $('lobby-guest'),
    catalogSection: $('lobby-catalog'),
    hostSection: $('lobby-host'),
    browserSection: $('lobby-browser'),
    roomSection: $('lobby-room'),
    roomSummary: $('lobby-room-summary'),
    roomSeats: $('lobby-room-seats'),
    roomBot: $('lobby-room-bot'),
    roomStart: $('lobby-room-start'),
    roomLeave: $('lobby-room-leave'),
    roomNote: $('lobby-room-note'),
    gameSection: $('lobby-game'),
    gameRoot: $('lobby-game-root'),
    gameBack: $('lobby-game-back'),
  };

  const state = {
    games: [],
    tables: [],
    guestName: '',
    table: null, // storedTable record {id, token}
    snapshot: null,
    inRoom: false,
    inGame: false,
    mounted: false,
    tableBusy: false,
    roomBusy: false,
    leaving: false,
    onLeave: null,
  };

  let timers = { tables: null, room: null };

  /* ---- status line ---- */
  function setStatus(message, kind = 'info') {
    el.status.textContent = message;
    el.status.dataset.kind = kind;
  }

  /* ---- storage ---- */
  function loadName() {
    let saved = '';
    try {
      saved = sessionStorage.getItem(STORAGE_KEY_NAME) || '';
    } catch { /* storage unavailable */ }
    state.guestName = cleanName(saved);
    el.guestName.value = state.guestName;
  }

  function saveName() {
    try {
      sessionStorage.setItem(STORAGE_KEY_NAME, state.guestName);
    } catch { /* ignore */ }
  }

  function storeTable(record) {
    state.table = record;
    try {
      if (record) sessionStorage.setItem(STORAGE_KEY_TABLE, JSON.stringify(record));
      else sessionStorage.removeItem(STORAGE_KEY_TABLE);
    } catch { /* ignore */ }
  }

  function requireName() {
    const name = cleanName(el.guestName.value);
    if (!name) {
      setStatus('Choose a guest name first.', 'error');
      el.guestName.focus();
      return null;
    }
    state.guestName = name;
    saveName();
    return name;
  }

  /* ---- views ---- */
  function showView(view) {
    const inLobby = view === 'lobby';
    el.guestSection.hidden = !inLobby;
    el.catalogSection.hidden = !inLobby;
    el.hostSection.hidden = !inLobby;
    el.browserSection.hidden = !inLobby;
    el.roomSection.hidden = view !== 'room';
    el.gameSection.hidden = view !== 'game';
  }

  /* ---- catalog ---- */
  async function loadCatalog() {
    const res = await api('/api/games');
    if (!res.ok) {
      setStatus(res.error, 'error');
      return;
    }
    state.games = Array.isArray(res.data) ? res.data : [];
    renderCatalog();
  }

  function renderCatalog() {
    el.gameList.textContent = '';
    if (state.games.length === 0) {
      const li = document.createElement('li');
      li.className = 'lobby-empty';
      li.textContent = 'The catalog is empty — server games may not be installed yet.';
      el.gameList.append(li);
      return;
    }
    for (const game of state.games) {
      const li = document.createElement('li');
      li.className = 'lobby-game-card';
      const name = document.createElement('span');
      name.className = 'lobby-game-name';
      name.textContent = game.name;
      const bounds = document.createElement('span');
      bounds.className = 'lobby-game-bounds';
      bounds.textContent = `${game.min}–${game.max} players`;
      li.append(name, bounds);
      el.gameList.append(li);
    }
    // Populate host form selects.
    const previous = el.hostGame.value;
    el.hostGame.textContent = '';
    for (const game of state.games) {
      const option = document.createElement('option');
      option.value = game.id;
      option.textContent = game.name;
      el.hostGame.append(option);
    }
    if (previous && state.games.some((g) => g.id === previous)) {
      el.hostGame.value = previous;
      renderSeatOptions();
    } else {
      renderSeatOptions();
    }
  }

  function selectedGame() {
    return state.games.find((g) => g.id === el.hostGame.value) || null;
  }

  function renderSeatOptions() {
    const game = selectedGame();
    const options = seatOptions(game);
    const previous = el.hostMax.value;
    el.hostMax.textContent = '';
    for (const n of options) {
      const option = document.createElement('option');
      option.value = String(n);
      option.textContent = `${n} seat${n === 1 ? '' : 's'}`;
      el.hostMax.append(option);
    }
    if (options.includes(Number(previous))) el.hostMax.value = previous;
    el.hostMax.disabled = options.length === 0;
  }

  /* ---- public table browser ---- */
  async function loadTables() {
    if (state.tableBusy) return;
    state.tableBusy = true;
    try {
      const res = await api('/api/tables');
      if (!res.ok) {
        setStatus(res.error, 'error');
        return;
      }
      state.tables = Array.isArray(res.data) ? res.data : [];
      renderTables();
    } finally {
      state.tableBusy = false;
    }
  }

  function renderTables() {
    el.tableList.textContent = '';
    el.tableEmpty.hidden = state.tables.length > 0;
    for (const table of state.tables) {
      const li = document.createElement('li');
      li.className = 'lobby-table-row';

      const info = document.createElement('div');
      info.className = 'lobby-table-info';
      const title = document.createElement('strong');
      title.textContent = gameLabel(table.game, state.games);
      const meta = document.createElement('span');
      meta.className = 'lobby-table-meta';
      meta.textContent = `hosted by ${table.hostName} · ${seatsLabel(table)} · ${table.phase}`;
      info.append(title, meta);

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'lobby-button';
      button.textContent = 'Join';
      const reason = joinBlockReason(table);
      if (reason) {
        button.disabled = true;
        button.setAttribute('aria-label', `Join table hosting ${table.hostName}: ${reason}`);
        button.title = reason;
      } else {
        button.setAttribute('aria-label', `Join table hosting ${table.hostName}`);
        button.addEventListener('click', () => joinTable(table.id));
      }

      li.append(info, button);
      el.tableList.append(li);
    }
  }

  /* ---- room (waiting) ---- */
  function enterRoom(record) {
    storeTable(record);
    state.inRoom = true;
    state.inGame = false;
    showView('room');
    pollRoom();
    startRoomTimer();
  }

  function leaveRoom(message) {
    stopRoomTimer();
    state.inRoom = false;
    state.inGame = false;
    state.snapshot = null;
    storeTable(null);
    if (state.mounted) {
      // Hand-back happens through onLeave; this path is for plain room exit.
      state.mounted = false;
      el.gameRoot.textContent = '';
    }
    showView('lobby');
    loadTables();
    if (message) setStatus(message);
    el.browserRefresh.focus();
  }

  async function pollRoom() {
    if (state.roomBusy || !state.table) return;
    state.roomBusy = true;
    try {
      const res = await api(`/api/tables/${encodeURIComponent(state.table.id)}`, {
        token: state.table.token,
      });
      if (!res.ok) {
        if (res.status === 404 || res.status === 401 || res.status === 403) {
          leaveRoom('That table is no longer available.');
        } else {
          setStatus(res.error, 'error');
        }
        return;
      }
      const snap = res.data;
      state.snapshot = snap;
      if (snap.phase === 'playing' || snap.phase === 'finished') {
        await handOffToGame(snap);
        return;
      }
      renderRoom(snap);
    } finally {
      state.roomBusy = false;
    }
  }

  function startRoomTimer() {
    stopRoomTimer();
    timers.room = setInterval(pollRoom, POLL_MS);
  }

  function stopRoomTimer() {
    if (timers.room) clearInterval(timers.room);
    timers.room = null;
  }

  function renderRoom(snap) {
    const game = state.games.find((g) => g.id === snap.game);
    el.roomSummary.textContent = `${gameLabel(snap.game, state.games)} — waiting for players.`;
    el.roomSeats.textContent = '';
    for (const line of roster(snap)) {
      const li = document.createElement('li');
      li.className = 'lobby-seat';
      li.textContent = line;
      el.roomSeats.append(li);
    }

    const isHost = snap.you === snap.host;
    el.roomBot.hidden = !isHost;
    el.roomStart.hidden = !isHost;

    const startReason = startBlockReason(snap, game);
    el.roomStart.disabled = !!startReason;
    el.roomStart.title = startReason || '';

    if (isHost) {
      el.roomNote.textContent = startReason
        ? `${startReason}. Add a computer opponent or wait for guests.`
        : 'You are the host — start whenever you are ready.';
    } else {
      const hostName = snap.players && snap.players[snap.host] ? snap.players[snap.host].name : 'the host';
      el.roomNote.textContent = `Waiting for ${hostName} to start.`;
    }
  }

  async function addBot() {
    if (!state.table) return;
    const res = await api(`/api/tables/${encodeURIComponent(state.table.id)}/bot`, {
      method: 'POST',
      body: {},
      token: state.table.token,
    });
    if (!res.ok) {
      setStatus(res.error, 'error');
      return;
    }
    state.snapshot = res.data;
    if (res.data && res.data.phase === 'waiting') renderRoom(res.data);
    else await handOffToGame(res.data);
  }

  async function startGame() {
    if (!state.table) return;
    const res = await api(`/api/tables/${encodeURIComponent(state.table.id)}/start`, {
      method: 'POST',
      body: {},
      token: state.table.token,
    });
    if (!res.ok) {
      setStatus(res.error, 'error');
      return;
    }
    await handOffToGame(res.data);
  }

  /* ---- hand-off to runtime ---- */
  async function handOffToGame(snap) {
    if (state.inGame || !state.table || !snap) return;
    state.inGame = true;
    stopRoomTimer();
    stopTablesTimer();
    showView('game');
    try {
      const runtime = await import('./runtime.mjs');
      state.mounted = true;
      const onLeave = () => {
        state.inGame = false;
        state.mounted = false;
        state.onLeave = null;
        el.gameRoot.textContent = '';
        // Return to the lobby; table is gone or finished for good.
        storeTable(null);
        showView('lobby');
        startTablesTimer();
        loadTables();
        setStatus('Back in the lobby. Pick another table.');
      };
      state.onLeave = onLeave;
      runtime.mount(el.gameRoot, {
        id: state.table.id,
        token: state.table.token,
        onLeave,
      });
    } catch (err) {
      state.inGame = false;
      setStatus(`Could not start the game view: ${err && err.message ? err.message : err}`, 'error');
      leaveRoom('The game client failed to load.');
    }
  }

  /* ---- join / host ---- */
  async function createTable(event) {
    event.preventDefault();
    const name = requireName();
    if (!name) return;
    const game = selectedGame();
    if (!game) {
      setStatus('Pick a game to host.', 'error');
      return;
    }
    const max = Number(el.hostMax.value);
    if (!seatOptions(game).includes(max)) {
      setStatus('Pick a seat count for that game.', 'error');
      return;
    }
    const res = await api('/api/tables', { method: 'POST', body: { game: game.id, name, max } });
    if (!res.ok) {
      setStatus(res.error, 'error');
      return;
    }
    setStatus(`Table opened. Invite guests or add a computer opponent.`);
    enterRoom({ id: res.data.id, token: res.data.token });
  }

  async function joinTable(id) {
    const name = requireName();
    if (!name) return;
    const res = await api(`/api/tables/${encodeURIComponent(id)}/join`, {
      method: 'POST',
      body: { name },
    });
    if (!res.ok) {
      setStatus(res.error, 'error');
      return;
    }
    setStatus('Seat taken. Welcome!');
    enterRoom({ id: res.data.id, token: res.data.token });
  }

  /* ---- tables timer ---- */
  function startTablesTimer() {
    stopTablesTimer();
    timers.tables = setInterval(loadTables, POLL_MS);
  }

  function stopTablesTimer() {
    if (timers.tables) clearInterval(timers.tables);
    timers.tables = null;
  }

  /* ---- boot & recovery ---- */
  async function recoverSession() {
    let raw = null;
    try {
      raw = sessionStorage.getItem(STORAGE_KEY_TABLE);
    } catch { /* ignore */ }
    const record = storedTable(raw);
    if (!record) {
      showView('lobby');
      return;
    }
    // Verify the table still exists and belongs to this guest.
    const res = await api(`/api/tables/${encodeURIComponent(record.id)}`, { token: record.token });
    if (!res.ok) {
      storeTable(null);
      setStatus('Your previous table has closed.', 'error');
      showView('lobby');
      return;
    }
    const snap = res.data;
    // Waiting tables return straight to the room; playing/finished tables
    // are re-entered so pollRoom hands off to the runtime immediately.
    enterRoom(record);
    if (snap.phase !== 'waiting') setStatus('Reconnecting to your game…');
  }

  function wire() {
    el.guestForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = cleanName(el.guestName.value);
      if (!name) {
        setStatus('Name cannot be empty.', 'error');
        return;
      }
      state.guestName = name;
      saveName();
      setStatus(`Saved. Hello, ${name}.`);
    });
    el.hostForm.addEventListener('submit', createTable);
    el.hostGame.addEventListener('change', renderSeatOptions);
    el.browserRefresh.addEventListener('click', loadTables);
    el.roomBot.addEventListener('click', addBot);
    el.roomStart.addEventListener('click', startGame);
    el.roomLeave.addEventListener('click', () => leaveRoom('You left the table.'));
    el.gameBack.addEventListener('click', () => {
      // Runtime owns result/rematch UI; this is the explicit lobby return.
      if (state.onLeave) state.onLeave();
      else showView('lobby');
    });
  }

  async function start() {
    loadName();
    wire();
    showView('lobby');
    await loadCatalog();
    await loadTables();
    startTablesTimer();
    await recoverSession();
  }

  start();
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  init();
}