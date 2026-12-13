// Shared helpers for the Table Sixteen QA acceptance suite.
// QA owns qa/ only; this module never imports implementation code beyond
// spawning servers as child processes and dynamically importing game modules.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const QA_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(QA_DIR, '..');
export const LOOPBACK = '127.0.0.1';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Find a free loopback port by binding :0 and closing immediately. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, LOOPBACK, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Spawn `node <script>` with cwd=root, wait until the HTTP port answers,
 * and return { url, port, child, logs(), stop() }.
 */
export async function startServer({ root, script, port, env = {} }) {
  const chosenPort = port ?? (await freePort());
  const base = `http://${LOOPBACK}:${chosenPort}`;
  const child = spawn(process.execPath, [script], {
    cwd: root,
    env: { ...process.env, PORT: String(chosenPort), HOST: LOOPBACK, NODE_ENV: 'test', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const chunks = [];
  const collect = (buf) => {
    chunks.push(buf);
    if (chunks.join('').length > 200_000) chunks.splice(0, chunks.length - 1);
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const logs = () => chunks.join('').split('\n').slice(-40).join('\n');

  const deadline = Date.now() + 10_000;
  let lastErr;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server exited early (code ${child.exitCode})\n${logs()}`);
    }
    try {
      // Any HTTP response (even 404) means the listener is up.
      await fetch(`${base}/api/games`, { signal: AbortSignal.timeout(1500) });
      break;
    } catch (err) {
      lastErr = err;
      await sleep(100);
    }
  }
  try {
    await fetch(`${base}/api/games`, { signal: AbortSignal.timeout(1500) });
  } catch {
    child.kill('SIGKILL');
    throw new Error(`server did not become ready at ${base}: ${lastErr?.message}\n${logs()}`);
  }

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    const winner = await Promise.race([exited, sleep(3000).then(() => 'timeout')]);
    if (winner === 'timeout') child.kill('SIGKILL');
    await exited;
  };
  return { url: base, port: chosenPort, child, logs, stop };
}

/**
 * Open the best available server:
 *  1. the real implementation at <repo>/server.mjs (integration mode), or
 *  2. the bundled QA fixture double at qa/fixture/server.mjs (standalone mode,
 *     used to prove the acceptance suite itself works before peers land).
 */
export async function openServer() {
  const real = path.join(REPO_ROOT, 'server.mjs');
  if (fs.existsSync(real)) {
    const s = await startServer({ root: REPO_ROOT, script: 'server.mjs' });
    return { ...s, kind: 'real' };
  }
  const fixture = path.join(QA_DIR, 'fixture', 'server.mjs');
  if (fs.existsSync(fixture)) {
    const s = await startServer({ root: QA_DIR, script: 'fixture/server.mjs' });
    return { ...s, kind: 'fixture' };
  }
  throw new Error('no server available: neither server.mjs nor qa/fixture/server.mjs exists');
}

/** JSON HTTP helper. Returns { status, json, text }. */
export async function req(base, method, pathname, { token, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(base + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text === '' ? null : JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

/** Poll fn() until truthy or timeout; returns last value. */
export async function pollUntil(fn, { timeout = 5000, interval = 100 } = {}) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await fn();
    if (value) return value;
    await sleep(interval);
  }
  return value;
}

/** Deterministic PRNG for seeded tournaments. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Recursively freeze a cloned state so any mutation inside apply() throws. */
export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

export function assertErrorResponse(res, what) {
  if (!(res.status >= 400 && res.status < 500)) {
    throw new Error(`${what}: expected 4xx, got ${res.status} ${res.text}`);
  }
  if (!res.json || typeof res.json.error !== 'string' || res.json.error.length === 0) {
    throw new Error(`${what}: error body must be {error: string}, got ${res.text}`);
  }
}
