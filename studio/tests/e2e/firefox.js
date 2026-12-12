// Tiny WebDriver BiDi driver for headless Firefox. No packages needed
// (Node 20 with --experimental-websocket).

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIREFOX = ['/usr/bin/firefox-esr', '/usr/bin/firefox'].find((f) => existsSync(f)) ?? null;
const scratch = path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp');

export async function launch({ width = 1440, height = 900 } = {}) {
  mkdirSync(scratch, { recursive: true });
  const profile = mkdtempSync(path.join(scratch, 'profile-'));
  const proc = spawn(FIREFOX, ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port=0'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const url = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`Firefox did not start: ${output}`)), 30000);
    const read = (chunk) => {
      output += chunk;
      const match = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };
    proc.stdout.on('data', read);
    proc.stderr.on('data', read);
    proc.on('exit', () => reject(new Error(`Firefox exited: ${output}`)));
  });

  const socket = new WebSocket(`${url}/session`);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('cannot connect to Firefox'));
  });
  let nextId = 1;
  const pending = new Map();
  const errors = [];
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'log.entryAdded' && message.params.level === 'error') {
      errors.push(message.params.text);
    }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.type === 'error') waiter.reject(new Error(`${message.error}: ${message.message}`));
    else waiter.resolve(message.result);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });

  await send('session.new', { capabilities: {} });
  await send('session.subscribe', { events: ['log.entryAdded'] });
  const context = (await send('browsingContext.getTree')).contexts[0].context;
  const setSize = (w, h) =>
    send('browsingContext.setViewport', { context, viewport: { width: w, height: h } });
  await setSize(width, height);

  /** Evaluate an expression in the page; the value must be JSON-serialisable. */
  async function evaluate(expression) {
    const result = await send('script.evaluate', {
      expression: `(async () => JSON.stringify(await (${expression})) ?? 'null')()`,
      target: { context },
      awaitPromise: true,
    });
    if (result.type === 'exception') throw new Error(result.exceptionDetails.text);
    return JSON.parse(result.result.value);
  }

  async function waitFor(expression, timeout = 10000) {
    const end = Date.now() + timeout;
    for (;;) {
      const value = await evaluate(expression);
      if (value) return value;
      if (Date.now() > end) {
        const shown = await evaluate(`[...document.querySelectorAll('#status, #depth, .dialog h2')].map((e) => e.textContent)`);
        throw new Error(`timed out waiting for: ${expression} (showing: ${shown.join(' | ')})`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  const actions = (list) => send('input.performActions', { context, actions: list });
  const centre = (selector) =>
    evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  const pointer = (steps) => actions([{ type: 'pointer', id: 'mouse', actions: steps }]);

  return {
    errors,
    evaluate,
    waitFor,
    setSize,
    goto: (target) => send('browsingContext.navigate', { context, url: target, wait: 'complete' }),
    async click(selector) {
      const { x, y } = await centre(selector);
      await pointer([{ type: 'pointerMove', x, y }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]);
    },
    async drag(from, to) {
      const a = await centre(from);
      const b = await centre(to);
      await pointer([
        { type: 'pointerMove', ...a },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', ...b, duration: 60 },
        { type: 'pointerUp', button: 0 },
      ]);
    },
    /** Press one key. Named keys use WebDriver code points. */
    async key(name) {
      const named = { ArrowLeft: '', ArrowRight: '', Home: '', End: '', Escape: '', Enter: '' };
      const value = named[name] ?? name;
      await actions([{ type: 'key', id: 'keys', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }]);
    },
    async screenshot(file) {
      const { data } = await send('browsingContext.captureScreenshot', { context });
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, Buffer.from(data, 'base64'));
    },
    async close() {
      const exited = new Promise((resolve) => proc.once('exit', resolve));
      await send('browser.close').catch(() => proc.kill());
      const timer = setTimeout(() => proc.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
