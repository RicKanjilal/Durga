// Shared helpers: start a Studio server with chosen engines, raw WS protocol client, process counting.
import { spawn, execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
export const QA = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = join(QA, '..', '..', '..');
export const STUDIO = process.env.QA_STUDIO ?? join(ROOT, 'studio');
export const RUN = process.env.QA_RUN ?? 'run2';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const E = (m) => join(QA, 'engines', `${m}.sh`);

export async function startServer({ port = 8471, engines = [] } = {}) {
  const args = ['server/main.js', '--port', String(port)];
  for (const [name, path] of engines) args.push('--engine', `${name}=${path}`);
  const proc = spawn('node', args, { cwd: STUDIO, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  proc.stdout.on('data', (d) => (output += d));
  proc.stderr.on('data', (d) => (output += d));
  for (let i = 0; i < 100 && !output.includes('Engines:'); i++) await sleep(50);
  if (!output.includes('Engines:')) throw new Error(`server did not start: ${output}`);
  return {
    proc, port, url: `http://127.0.0.1:${port}/`,
    output: () => output,
    async stop() {
      if (proc.exitCode !== null) return;
      const gone = new Promise((r) => proc.once('exit', r));
      proc.kill('SIGTERM');
      const t = setTimeout(() => proc.kill('SIGKILL'), 4000);
      await gone; clearTimeout(t);
    },
  };
}

/** Raw protocol client. */
export async function connect(port, { origin = `http://127.0.0.1:${port}` } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const messages = [];
  const waiters = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    m._t = Date.now();
    messages.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  };
  let closed = false;
  ws.onclose = () => (closed = true);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws failed')); });
  const c = {
    ws, messages, get closed() { return closed; },
    send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    wait(pred, ms = 15000) {
      const found = messages.find((m) => !m._seen && pred(m));
      if (found) { found._seen = true; return Promise.resolve(found); }
      return new Promise((resolve, reject) => {
        const w = { pred, resolve: (m) => { clearTimeout(t); m._seen = true; resolve(m); } };
        const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error(`timeout waiting (${ms} ms)`)); }, ms);
        waiters.push(w);
      });
    },
    close: () => ws.close(),
  };
  return c;
}

/** Count live processes whose command line contains `needle`. */
export function procCount(needle) {
  try {
    return execSync(`ps -ww -eo pid,args`, { encoding: 'utf8' }).split('\n')
      .filter((l) => l.includes(needle) && !l.includes('ps -eo') && !l.includes('grep')).length;
  } catch { return -1; }
}
export function procs(needle) {
  return execSync(`ps -ww -eo pid,etimes,args`, { encoding: 'utf8' }).split('\n').filter((l) => l.includes(needle));
}
export const readLog = (name) => (existsSync(join(QA, 'logs', process.env.QA_RUN ?? 'run2', `${name}.log`)) ? readFileSync(join(QA, 'logs', process.env.QA_RUN ?? 'run2', `${name}.log`), 'utf8') : '');
export const clearLog = (name) => writeFileSync(join(QA, 'logs', process.env.QA_RUN ?? 'run2', `${name}.log`), '');
