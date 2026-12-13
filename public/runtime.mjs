// Table Sixteen — shared match runtime (public/runtime.mjs).
//
// The lobby calls mount(root, {id, token, onLeave}) once a table reaches the
// playing or finished phase. From then on this module owns the root element:
// it polls the table snapshot, dynamically imports public/games/<id>.mjs,
// renders the game with render(root, view, moves, send), keeps the turn and
// player status accessible, resolves version races, and offers result,
// rematch and return-to-lobby.
//
// Contract notes (README):
//   GET  /api/tables/:id            -> snapshot, Bearer token
//   POST /api/tables/:id/move       -> {version, move}, Bearer token
//   POST /api/tables/:id/rematch    -> {} (host only), Bearer token
//   errors are {error} with HTTP 4xx; poll every second; all JSON.
//
// createMatchRuntime() is the dependency-injected core (fetch, timers, DOM,
// module importer) used by tests/runtime.test.mjs. Nothing touches the DOM
// at import time.

const POLL_MS = 1000;
const STYLE_ID = 't16-runtime-style';
const P = 't16rt'; // class namespace for all scoped styles

const CSS = `
.${P}-root{max-width:56rem;margin:0 auto;padding:0.75rem;font-family:system-ui,sans-serif;color:#1c2333}
.${P}-root *{box-sizing:border-box}
.${P}-head{display:flex;flex-wrap:wrap;gap:0.5rem 1rem;align-items:baseline}
.${P}-title{margin:0;font-size:1.25rem}
.${P}-badge{font-size:0.75rem;text-transform:uppercase;letter-spacing:0.06em;background:#e8ecf7;border-radius:999px;padding:0.2rem 0.6rem;color:#3a4257}
.${P}-players{list-style:none;display:flex;flex-wrap:wrap;gap:0.4rem;width:100%;margin:0.25rem 0;padding:0}
.${P}-player{border:1px solid #c6cde0;border-radius:0.5rem;padding:0.3rem 0.6rem;font-size:0.9rem;background:#fff}
.${P}-player[data-you="true"]{border-color:#2f6df6;font-weight:600}
.${P}-player[data-winner="true"]{border-color:#d99a00;background:#fdf3d7}
.${P}-tag{font-size:0.75rem;color:#5a6378}
.${P}-turn{min-height:1.4rem;font-size:0.95rem;margin:0.5rem 0 0}
.${P}-board{margin:0.75rem 0;min-width:0}
.${P}-root{min-width:0}
.${P}-status{min-height:1.4rem;font-size:0.95rem;margin:0.25rem 0}
.${P}-status[data-error="true"]{color:#b3261e}
.${P}-result{border:1px solid #d99a00;background:#fdf3d7;border-radius:0.5rem;padding:0.5rem 0.75rem;margin:0.5rem 0}
.${P}-actions{display:flex;flex-wrap:wrap;gap:0.5rem;margin-top:0.75rem}
.${P}-btn{font:inherit;min-height:2.75rem;min-width:2.75rem;padding:0.4rem 1rem;border-radius:0.5rem;border:1px solid #2f6df6;background:#2f6df6;color:#fff;cursor:pointer}
.${P}-btn[data-kind="secondary"]{background:#fff;color:#1c2333;border-color:#c6cde0}
.${P}-btn:focus-visible{outline:3px solid #9db9ff;outline-offset:2px}
`;

function h(doc, tag, attrs, ...children) {
  const el = doc.createElement(tag);
  if (attrs) {
    for (const key of Object.keys(attrs)) {
      const value = attrs[key];
      if (value === undefined || value === null || value === false) continue;
      el.setAttribute(key, value === true ? '' : String(value));
    }
  }
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      el.appendChild(doc.createTextNode(String(child)));
    } else {
      el.appendChild(child);
    }
  }
  return el;
}

function setChildren(el, kids) {
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren(...kids);
    return;
  }
  while (el.firstChild) el.removeChild(el.firstChild);
  for (const kid of kids) el.appendChild(kid);
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function ensureStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  const head = doc.head;
  if (!head || typeof head.appendChild !== 'function') return;
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.setAttribute('id', STYLE_ID);
  style.textContent = CSS;
  head.appendChild(style);
}

function defaultImport(game) {
  if (typeof game !== 'string' || !/^[A-Za-z0-9_-]+$/.test(game)) {
    return Promise.reject(new TypeError('invalid game id: ' + String(game)));
  }
  return import('./games/' + game + '.mjs');
}

/**
 * Dependency-injected match runtime. mount() wraps this with real
 * fetch/timers/DOM; tests pass stubs.
 */
export function createMatchRuntime(options) {
  const opts = options || {};
  const root = opts.root;
  const id = opts.id;
  const token = opts.token;
  const onLeave = typeof opts.onLeave === 'function' ? opts.onLeave : function () {};
  const fetchImpl = typeof opts.fetchImpl === 'function'
    ? opts.fetchImpl
    : function (url, init) { return globalThis.fetch(url, init); };
  const importModule = typeof opts.importModule === 'function'
    ? opts.importModule
    : defaultImport;
  const timers = opts.timers || {
    setTimeout: function (fn, ms) { return setTimeout(fn, ms); },
    clearTimeout: function (t) { clearTimeout(t); },
  };
  const doc = opts.doc === undefined ? globalThis.document : opts.doc;
  const pollMs = typeof opts.pollMs === 'number' ? opts.pollMs : POLL_MS;

  if (!root || typeof root.appendChild !== 'function') {
    throw new TypeError('runtime: a root element is required');
  }
  if (typeof id !== 'string' || !id) {
    throw new TypeError('runtime: a table id is required');
  }
  if (typeof token !== 'string' || !token) {
    throw new TypeError('runtime: a seat token is required');
  }

  const basePath = '/api/tables/' + encodeURIComponent(id);

  let disposed = false;
  let left = false;
  let fatal = false;
  let timer = null;
  let snapshot = null;
  let gameModule = null;
  let transientError = null;
  let lastStateKey = null;
  let lastChromeKey = null;
  let sendInFlight = null;
  let ui = null;

  // ---------- DOM scaffolding ----------

  function build() {
    if (ui || !doc || typeof doc.createElement !== 'function') return;
    ensureStyles(doc);
    const shell = h(doc, 'div', { class: P + '-root' });
    const head = h(doc, 'header', { class: P + '-head' });
    const title = h(doc, 'h2', { class: P + '-title' }, '');
    const badge = h(doc, 'span', { class: P + '-badge' }, '');
    const players = h(doc, 'ul', { class: P + '-players' });
    const turn = h(doc, 'p', { class: P + '-turn', 'aria-live': 'polite' }, '');
    const board = h(doc, 'div', { class: P + '-board' });
    const status = h(doc, 'div', { class: P + '-status', role: 'status', 'aria-live': 'polite' }, '');
    const actions = h(doc, 'div', { class: P + '-actions' });
    setChildren(head, [title, badge, players, turn]);
    setChildren(shell, [head, board, status, actions]);
    setChildren(root, [shell]);
    ui = { head: head, title: title, badge: badge, players: players, turn: turn, board: board, status: status, actions: actions };
  }

  function seatName(seat) {
    if (!snapshot || typeof seat !== 'number' || seat < 0 || seat >= snapshot.players.length) return 'seat ' + String(seat);
    return snapshot.players[seat].name;
  }

  function renderChrome() {
    build();
    if (!ui || !snapshot) return;
    const s = snapshot;
    const you = typeof s.you === 'number' ? s.you : null;

    setText(ui.title, gameModule && gameModule.name ? String(gameModule.name) : String(s.game));
    setText(ui.badge, String(s.phase));

    const winnerSet = s.result && Array.isArray(s.result.winners) ? s.result.winners : [];
    const items = [];
    for (let seat = 0; seat < s.players.length; seat += 1) {
      const p = s.players[seat];
      const tags = [];
      if (p.bot) tags.push('computer');
      if (seat === s.host) tags.push('host');
      if (seat === you) tags.push('you');
      const label = String(seat + 1) + '. ' + p.name;
      items.push(h(doc, 'li', {
        class: P + '-player',
        'data-you': String(seat === you),
        'data-winner': String(winnerSet.indexOf(seat) !== -1),
      }, label, tags.length ? h(doc, 'span', { class: P + '-tag' }, ' (' + tags.join(', ') + ')') : ''));
    }
    setChildren(ui.players, items);

    let turnText;
    if (s.phase === 'waiting') turnText = 'Waiting for players...';
    else if (s.phase === 'finished') turnText = 'Match finished.';
    else if (you === null) turnText = 'Spectating.';
    else if (Array.isArray(s.moves) && s.moves.length > 0) {
      turnText = 'Your turn - ' + s.moves.length + ' legal ' + (s.moves.length === 1 ? 'move' : 'moves') + ' available.';
    } else turnText = 'Waiting for the other players...';
    setText(ui.turn, turnText);

    // status region: fatal/transient error takes precedence, then result
    setChildren(ui.status, []);
    ui.status.setAttribute('data-error', String(Boolean(transientError)));
    if (transientError) {
      ui.status.appendChild(doc.createTextNode(transientError));
    } else if (s.phase === 'finished' && s.result) {
      const winners = (s.result.winners || []).map(seatName).join(', ');
      const box = h(doc, 'div', { class: P + '-result' },
        h(doc, 'strong', {}, winners ? 'Winner' + (s.result.winners.length > 1 ? 's' : '') + ': ' + winners : 'Draw'),
        s.result.summary ? h(doc, 'span', {}, ' - ' + s.result.summary) : '');
      ui.status.appendChild(box);
    }

    // actions: rematch (host, finished) + leave table
    const kids = [];
    if (s.phase === 'finished' && typeof s.host === 'number' && s.host === you) {
      const rematch = h(doc, 'button', { class: P + '-btn', type: 'button' }, 'Rematch');
      rematch.addEventListener('click', function () { rematchNow(); });
      kids.push(rematch);
    }
    const leave = h(doc, 'button', { class: P + '-btn', 'data-kind': 'secondary', type: 'button' }, 'Leave table');
    leave.addEventListener('click', function () { leaveTable(); });
    kids.push(leave);
    setChildren(ui.actions, kids);
  }

  function renderBoard() {
    build();
    if (!ui || !snapshot) return;
    const s = snapshot;
    if (gameModule && typeof gameModule.render === 'function') {
      const moves = Array.isArray(s.moves) ? s.moves : [];
      gameModule.render(ui.board, s.view, moves, sendMove);
    } else {
      setChildren(ui.board, [h(doc, 'p', {}, gameModule ? 'This game cannot be displayed.' : 'Loading game...')]);
    }
  }

  function maybeRender() {
    build();
    if (!ui || !snapshot) return;
    const s = snapshot;
    const stateKey = JSON.stringify([s.phase, s.version, s.you, s.host, s.players, s.result]);
    const chromeKey = JSON.stringify([stateKey, gameModule ? gameModule.name : null, transientError, fatal]);
    if (chromeKey !== lastChromeKey) {
      lastChromeKey = chromeKey;
      renderChrome();
    }
    if (stateKey !== lastStateKey) {
      lastStateKey = stateKey;
      renderBoard();
    }
  }

  // ---------- networking ----------

  async function api(path, init) {
    const headers = { accept: 'application/json', authorization: 'Bearer ' + token };
    let body;
    if (init && init.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(init.body);
    }
    const res = await fetchImpl(basePath + path, { method: (init && init.method) || 'GET', headers: headers, body: body });
    let data = null;
    try { data = await res.json(); } catch (err) { data = null; }
    return { status: res.status, ok: res.status >= 200 && res.status < 300, data: data };
  }

  function setTransientError(message) {
    if (transientError === message) return;
    transientError = message;
    maybeRender();
  }

  function scheduleNext() {
    if (disposed || left) return;
    if (timer !== null) timers.clearTimeout(timer);
    timer = timers.setTimeout(function () { timer = null; poll(); }, pollMs);
  }

  async function poll() {
    if (disposed || left) return;
    let res;
    try {
      res = await api('');
    } catch (err) {
      if (disposed || left) return;
      setTransientError('Network error - retrying...');
      scheduleNext();
      return;
    }
    if (disposed || left) return;
    if (res.ok && res.data && typeof res.data === 'object') {
      setTransientError(null);
      await adoptSnapshot(res.data);
      scheduleNext();
    } else if (res.status === 401 || res.status === 403) {
      fatalError((res.data && res.data.error) || 'You no longer have access to this table.');
    } else if (res.status === 404) {
      fatalError((res.data && res.data.error) || 'This table no longer exists.');
    } else {
      setTransientError((res.data && res.data.error) || 'Could not refresh the table (' + res.status + ').');
      scheduleNext();
    }
  }

  async function adoptSnapshot(snap) {
    if (disposed || left || !snap || typeof snap !== 'object') return;
    snapshot = snap;
    const gid = snap.game;
    if (!gameModule && typeof gid === 'string') {
      try {
        gameModule = await importModule(gid);
      } catch (err) {
        gameModule = null;
        setTransientError('Could not load game ' + gid + ': ' + (err && err.message ? err.message : String(err)));
      }
    }
    maybeRender();
    if (snapshot.phase === 'waiting') {
      // The waiting room belongs to the lobby; hand control back.
      leaveTable();
    }
  }

  // ---------- moves ----------

  async function sendMove(move) {
    if (disposed || left || !snapshot) return;
    const s = snapshot;
    if (s.phase !== 'playing') return;
    // moves is [] for spectators and inactive seats; the server is the
    // final authority even if a buggy board calls send anyway.
    if (!Array.isArray(s.moves) || s.moves.length === 0) return;
    if (sendInFlight) return; // one move at a time; stale versions are rejected server-side
    const version = s.version;
    const ticket = { version: version };
    sendInFlight = ticket;
    let res;
    try {
      res = await api('/move', { method: 'POST', body: { version: version, move: move } });
    } catch (err) {
      if (sendInFlight === ticket) sendInFlight = null;
      if (disposed || left) return;
      setTransientError('Network error - move not sent.');
      await refresh();
      return;
    }
    if (sendInFlight === ticket) sendInFlight = null;
    if (disposed || left) return;
    if (res.ok && res.data && typeof res.data === 'object') {
      setTransientError(null);
      await adoptSnapshot(res.data);
      return;
    }
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      fatalError((res.data && res.data.error) || 'Move rejected.');
      return;
    }
    // Invalid or stale move (version race): surface the server error, then
    // re-sync with a fresh snapshot so the next attempt uses the new version.
    setTransientError((res.data && res.data.error) || 'Move rejected (' + res.status + ').');
    await refresh();
  }

  async function refresh() {
    if (disposed || left) return;
    let res;
    try {
      res = await api('');
    } catch (err) {
      return; // keep the error message; polling will retry
    }
    if (disposed || left) return;
    if (res.ok && res.data && typeof res.data === 'object') {
      await adoptSnapshot(res.data);
    }
  }

  // ---------- rematch / lifecycle ----------

  async function rematchNow() {
    if (disposed || left || !snapshot) return;
    if (snapshot.phase !== 'finished') return;
    const you = typeof snapshot.you === 'number' ? snapshot.you : null;
    if (you === null || you !== snapshot.host) return;
    let res;
    try {
      res = await api('/rematch', { method: 'POST', body: {} });
    } catch (err) {
      if (!disposed && !left) setTransientError('Network error - rematch not sent.');
      return;
    }
    if (disposed || left) return;
    if (res.ok && res.data && typeof res.data === 'object') {
      setTransientError(null);
      await adoptSnapshot(res.data);
    } else if (res.status === 401 || res.status === 403 || res.status === 404) {
      fatalError((res.data && res.data.error) || 'Rematch rejected.');
    } else {
      setTransientError((res.data && res.data.error) || 'Rematch rejected (' + res.status + ').');
    }
  }

  function stopTimers() {
    if (timer !== null) {
      timers.clearTimeout(timer);
      timer = null;
    }
  }

  function leaveTable() {
    if (disposed || left) return;
    left = true;
    stopTimers();
    onLeave();
  }

  function fatalError(message) {
    if (disposed || left) return;
    fatal = true;
    transientError = message;
    maybeRender();
    leaveTable();
  }

  function start() {
    if (disposed) return;
    build();
    poll();
  }

  function stop() {
    disposed = true;
    stopTimers();
  }

  return {
    start: start,
    stop: stop,
    sendMove: sendMove,
    snapshot: function () { return snapshot; },
  };
}

/**
 * Lobby entry point. Call once when a table reaches playing/finished.
 * Returns {stop} so the lobby can also tear the runtime down itself;
 * onLeave() is invoked when the runtime wants the lobby back (leave
 * button, table gone, back to waiting, or expired credentials).
 */
export function mount(root, options) {
  const opts = options || {};
  const runtime = createMatchRuntime({
    root: root,
    id: opts.id,
    token: opts.token,
    onLeave: opts.onLeave,
  });
  runtime.start();
  return { stop: function () { runtime.stop(); } };
}
