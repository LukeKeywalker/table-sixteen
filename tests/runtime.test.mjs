// Runtime worker tests: node --test tests/runtime.test.mjs
// The runtime is browser code; these tests exercise it headlessly with a
// minimal fake DOM, fake fetch and fake timers, plus one real dynamic import
// of a temporary fixture game module (kept outside the repo).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MOD = await import('../public/runtime.mjs');

// ---------- minimal fake DOM ----------

class FakeNode {
  constructor(nodeType, text) { this.nodeType = nodeType; this._text = text || ''; }
  get textContent() {
    let out = this._text;
    for (const c of this.children || []) out += c.nodeType === 3 ? c._text : c.textContent;
    return out;
  }
  set textContent(v) { this._text = String(v); this.children = []; }
}

class FakeElement extends FakeNode {
  constructor(tag) {
    super(1, '');
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.parentElement = null;
  }
  get firstChild() { return this.children.length ? this.children[0] : null; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
  removeChild(child) {
    this.children = this.children.filter((c) => c !== child);
    child.parentElement = null;
    return child;
  }
  replaceChildren(...kids) {
    for (const c of this.children) c.parentElement = null;
    this.children = [];
    for (const k of kids) { k.parentElement = this; this.children.push(k); }
  }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  dispatch(type) { for (const fn of this.listeners[type] || []) fn({ type }); }
}

function fakeDocument() {
  const head = new FakeElement('head');
  const doc = {
    head,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeNode(3, text),
    getElementById(id) {
      const walk = (el) => {
        for (const child of el.children || []) {
          if (child.nodeType === 1) {
            if (child.getAttribute('id') === id) return child;
            const hit = walk(child);
            if (hit) return hit;
          }
        }
        return null;
      };
      return walk(head);
    },
  };
  return doc;
}

function collectText(el) {
  if (!el) return '';
  if (el.nodeType === 3) return el._text;
  return (el._text || '') + (el.children || []).map(collectText).join('');
}

function findAll(el, pred, out = []) {
  if (el.nodeType === 1) {
    if (pred(el)) out.push(el);
    for (const c of el.children) findAll(c, pred, out);
  }
  return out;
}

const byClass = (el, cls) => findAll(el, (n) => (n.getAttribute('class') || '').split(/\s+/).includes(cls));

// ---------- fake timers / fetch ----------

function fakeTimers() {
  let nextId = 1;
  const pending = new Map();
  return {
    setTimeout(fn) { const id = nextId++; pending.set(id, fn); return id; },
    clearTimeout(id) { pending.delete(id); },
    async tick() {
      const jobs = [...pending.values()];
      pending.clear();
      for (const fn of jobs) await fn();
      // let the async poll chains kicked off by the callbacks settle
      await new Promise((resolve) => setImmediate(resolve));
    },
    pendingCount() { return pending.size; },
  };
}

function response(status, data) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() {
      if (data === undefined) throw new Error('no body');
      return data;
    },
  };
}

function snap(over) {
  return Object.assign({
    id: 'T1', game: 'demo', max: 2, phase: 'playing',
    players: [{ name: 'Ada', bot: false }, { name: 'Rob', bot: true }],
    you: 0, host: 0, version: 1, view: { tag: 'v1' },
    moves: [{ cell: 0 }], result: null,
  }, over);
}

function makeGame(renders) {
  return {
    id: 'demo',
    name: 'Demo Game',
    render(board, view, moves, send) {
      renders.push({ board, view, moves, send });
      board.textContent = 'board:' + view.tag + ':' + moves.length;
    },
  };
}

function setup(handler, overrides) {
  const renders = [];
  const calls = [];
  const timers = fakeTimers();
  const doc = fakeDocument();
  const root = new FakeElement('div');
  let leftCount = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  const rt = MOD.createMatchRuntime(Object.assign({
    root, id: 'T1', token: 'seat-token-1',
    onLeave: () => { leftCount += 1; },
    fetchImpl, timers, doc,
    importModule: async () => makeGame(renders),
  }, overrides));
  return { rt, renders, calls, timers, doc, root, leftCount: () => leftCount, game: makeGame(renders) };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

// ---------- tests ----------

test('module imports without a DOM and exposes the contract', async () => {
  assert.equal(typeof MOD.mount, 'function');
  assert.equal(typeof MOD.createMatchRuntime, 'function');
  assert.equal(globalThis.document, undefined, 'test env must be headless');
});

test('mount validates root, id and token', () => {
  const doc = fakeDocument();
  assert.throws(() => MOD.mount(null, { id: 'T1', token: 'x' }), /root element/);
  assert.throws(() => MOD.mount(new FakeElement('div'), { token: 'x' }), /table id/);
  assert.throws(() => MOD.mount(new FakeElement('div'), { id: 'T1' }), /seat token/);
  void doc;
});

test('start fetches the snapshot with auth and renders the game', async () => {
  const s = setup(async (url, init) => {
    assert.equal(url, '/api/tables/T1');
    assert.equal(init.method, 'GET');
    assert.equal(init.headers.authorization, 'Bearer seat-token-1');
    return response(200, snap());
  });
  s.rt.start();
  await flush();
  assert.equal(s.renders.length, 1, 'game rendered once');
  const r = s.renders[0];
  assert.deepEqual(r.view, { tag: 'v1' });
  assert.deepEqual(r.moves, [{ cell: 0 }]);
  assert.equal(typeof r.send, 'function');
  assert.equal(byClass(s.root, 't16rt-title')[0].textContent, 'Demo Game');
  assert.match(collectText(s.root), /Your turn/);
  assert.match(collectText(s.root), /Ada/);
  assert.match(collectText(s.root), /Rob/);
  assert.match(collectText(s.root), /computer/);
  assert.equal(s.timers.pendingCount(), 1, 'poll scheduled');
});

test('does not re-render when the version is unchanged', async () => {
  let n = 0;
  const s = setup(async () => {
    n += 1;
    return response(200, snap({ version: n === 1 ? 1 : 1 }));
  });
  s.rt.start();
  await flush();
  assert.equal(s.renders.length, 1);
  await s.timers.tick(); // second poll, same version
  assert.equal(s.renders.length, 1, 'no re-render on identical snapshot');
  await s.timers.tick();
  assert.equal(s.renders.length, 1);
});

test('re-renders when the version changes', async () => {
  let n = 0;
  const s = setup(async () => {
    n += 1;
    return response(200, snap({ version: n, view: { tag: 'v' + n } }));
  });
  s.rt.start();
  await flush();
  await s.timers.tick();
  await s.timers.tick();
  assert.equal(s.renders.length, 3);
  assert.equal(s.renders[2].view.tag, 'v3');
});

test('send posts {version, move} with auth and adopts the returned snapshot', async () => {
  const s = setup(async (url, init) => {
    if (init.method === 'POST' && url === '/api/tables/T1/move') {
      assert.equal(init.headers.authorization, 'Bearer seat-token-1');
      assert.equal(init.headers['content-type'], 'application/json');
      assert.deepEqual(JSON.parse(init.body), { version: 1, move: { cell: 3 } });
      return response(200, snap({ version: 2, moves: [], view: { tag: 'v2' } }));
    }
    return response(200, snap());
  });
  s.rt.start();
  await flush();
  assert.equal(s.renders.length, 1);
  await s.renders[0].send({ cell: 3 });
  assert.equal(s.renders.length, 2, 're-rendered after move response');
  assert.equal(s.rt.snapshot().version, 2);
  assert.match(collectText(s.root), /Waiting for the other players/);
});

test('stale move: shows the server error and re-syncs to the fresh snapshot', async () => {
  const s = setup(async (url, init) => {
    if (init.method === 'POST' && url === '/api/tables/T1/move') {
      return response(409, { error: 'stale version' });
    }
    return response(200, snap({ version: 7, view: { tag: 'v7' }, moves: [{ cell: 9 }] }));
  });
  s.rt.start();
  await flush();
  await s.renders[0].send({ cell: 1 });
  assert.equal(s.rt.snapshot().version, 7, 'resynced after conflict');
  const status = byClass(s.root, 't16rt-status')[0];
  assert.equal(status.getAttribute('data-error'), 'true');
  assert.match(collectText(status), /stale version/);
});

test('spectator with empty moves cannot send', async () => {
  let posts = 0;
  const s = setup(async (url, init) => {
    if (init.method === 'POST') posts += 1;
    return response(200, snap({ you: null, moves: [], view: { tag: 'v1' } }));
  });
  s.rt.start();
  await flush();
  assert.equal(s.renders.length, 1);
  assert.deepEqual(s.renders[0].moves, []);
  await s.renders[0].send({ cell: 0 });
  assert.equal(posts, 0, 'no POST for a seat with no legal moves');
  assert.match(collectText(s.root), /Spectating/);
});

test('finished: result shown, host gets rematch, rematch returning to waiting leaves to lobby', async () => {
  const result = { winners: [1], summary: 'Rob outlasted everyone.' };
  let rematchPosts = 0;
  const s = setup(async (url, init) => {
    if (init.method === 'POST' && url === '/api/tables/T1/rematch') {
      rematchPosts += 1;
      assert.equal(init.headers.authorization, 'Bearer seat-token-1');
      assert.deepEqual(JSON.parse(init.body), {});
      return response(200, snap({ phase: 'waiting', version: 3, moves: [], result: null }));
    }
    return response(200, snap({ phase: 'finished', version: 2, moves: [], result }));
  });
  s.rt.start();
  await flush();
  const status = byClass(s.root, 't16rt-status')[0];
  assert.match(collectText(status), /Winner: Rob/);
  assert.match(collectText(status), /Rob outlasted everyone\./);
  const buttons = findAll(s.root, (n) => n.tagName === 'BUTTON');
  const rematchBtn = buttons.find((b) => b.textContent === 'Rematch');
  assert.ok(rematchBtn, 'host sees a rematch button');
  rematchBtn.dispatch('click');
  await flush();
  assert.equal(rematchPosts, 1);
  assert.equal(s.leftCount(), 1, 'back to waiting hands control to the lobby');
  assert.equal(s.timers.pendingCount(), 0, 'polling stopped after leaving');
});

test('finished: non-host sees no rematch button', async () => {
  const s = setup(async () => response(200, snap({
    phase: 'finished', version: 2, moves: [], you: 1,
    result: { winners: [0], summary: 'Ada wins.' },
  })));
  s.rt.start();
  await flush();
  const buttons = findAll(s.root, (n) => n.tagName === 'BUTTON');
  assert.equal(buttons.find((b) => b.textContent === 'Rematch'), undefined);
  assert.ok(buttons.find((b) => b.textContent === 'Leave table'));
});

test('leave button hands control back to the lobby exactly once', async () => {
  const s = setup(async () => response(200, snap()));
  s.rt.start();
  await flush();
  const leave = findAll(s.root, (n) => n.tagName === 'BUTTON').find((b) => b.textContent === 'Leave table');
  leave.dispatch('click');
  leave.dispatch('click');
  assert.equal(s.leftCount(), 1);
  assert.equal(s.timers.pendingCount(), 0);
});

test('first snapshot already waiting hands control back immediately', async () => {
  const s = setup(async () => response(200, snap({ phase: 'waiting', moves: [] })));
  s.rt.start();
  await flush();
  assert.equal(s.leftCount(), 1);
  assert.equal(s.timers.pendingCount(), 0);
});

test('401 while polling is fatal: error shown, lobby takes over, no timers left', async () => {
  let n = 0;
  const s = setup(async () => {
    n += 1;
    return n === 1
      ? response(200, snap())
      : response(401, { error: 'seat token revoked' });
  });
  s.rt.start();
  await flush();
  await s.timers.tick();
  assert.equal(s.leftCount(), 1);
  assert.equal(s.timers.pendingCount(), 0);
  const status = byClass(s.root, 't16rt-status')[0];
  assert.match(collectText(status), /seat token revoked/);
});

test('network error during polling is transient and polling continues', async () => {
  let n = 0;
  const s = setup(async () => {
    n += 1;
    if (n === 2) throw new Error('offline');
    return response(200, snap());
  });
  s.rt.start();
  await flush();
  await s.timers.tick(); // fails
  const status = byClass(s.root, 't16rt-status')[0];
  assert.match(collectText(status), /Network error/);
  assert.equal(s.timers.pendingCount(), 1, 'still scheduled');
  await s.timers.tick(); // recovers
  assert.equal(s.leftCount(), 0);
});

test('stop() halts all polling', async () => {
  let gets = 0;
  const s = setup(async () => { gets += 1; return response(200, snap()); });
  s.rt.start();
  await flush();
  assert.equal(gets, 1);
  s.rt.stop();
  await s.timers.tick();
  assert.equal(gets, 1, 'no fetch after stop');
  assert.equal(s.timers.pendingCount(), 0);
});

test('scoped styles are injected once per document', async () => {
  const doc = fakeDocument();
  const mk = () => MOD.createMatchRuntime({
    root: new FakeElement('div'), id: 'T1', token: 't', doc,
    fetchImpl: async () => response(200, snap()),
    timers: fakeTimers(),
    importModule: async () => makeGame([]),
  });
  const a = mk();
  const b = mk();
  a.start();
  b.start();
  await flush();
  const styles = findAll(doc.head, (n) => n.tagName === 'STYLE');
  assert.equal(styles.length, 1);
  assert.equal(styles[0].getAttribute('id'), 't16-runtime-style');
  assert.match(styles[0].textContent, /\.t16rt-root/);
});

test('a real ES module game renders through the runtime', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 't16-runtime-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'fixture-game.mjs');
  await writeFile(file, [
    'export const id = "fixture";',
    'export const name = "Fixture Game";',
    'export function render(root, view, moves, send) {',
    '  root.textContent = "fixture:" + view.n + ":" + moves.length;',
    '}',
    '',
  ].join('\n'));
  const s = setup(async () => response(200, snap({
    game: 'fixture', view: { n: 5 }, moves: [{ a: 1 }, { a: 2 }],
  })), {
    importModule: async (game) => {
      assert.equal(game, 'fixture');
      return import(pathToFileURL(file).href);
    },
  });
  s.rt.start();
  await flush();
  const board = byClass(s.root, 't16rt-board')[0];
  assert.equal(board.textContent, 'fixture:5:2');
  assert.equal(byClass(s.root, 't16rt-title')[0].textContent, 'Fixture Game');
});
