// Zero-dependency headless Firefox driver (WebDriver BiDi) for design review and UI checks.
// Run scripts with: node --experimental-websocket yourscript.mjs
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const KEYS = { Enter: '', Escape: '', Space: ' ', ArrowLeft: '', ArrowUp: '',
  ArrowRight: '', ArrowDown: '', Home: '', End: '', Control: '', Tab: '' };

export async function launch({ width = 1440, height = 900, port = 9300 + (process.pid % 600) } = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'bidi-'));
  const proc = spawn('firefox', ['--headless', '--no-remote', '--profile', profile,
    '--remote-debugging-port', String(port)], { stdio: ['ignore', 'ignore', 'pipe'] });
  const close = async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      const gone = new Promise(resolve => proc.once('exit', resolve));
      proc.kill('SIGKILL');
      await gone;
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Firefox did not open the BiDi port in 30 s')), 30000);
      proc.stderr.on('data', d => { if (String(d).includes('WebDriver BiDi listening')) { clearTimeout(timer); resolve(); } });
      proc.on('exit', () => { clearTimeout(timer); reject(new Error('Firefox exited during start-up')); });
    });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('BiDi socket failed')); });
    const pending = new Map(), errors = [];
    let id = 0;
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.method === 'log.entryAdded' && m.params.level === 'error') errors.push(m.params.text);
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      m.type === 'error' ? p.reject(new Error(`${m.error}: ${m.message}`)) : p.resolve(m.result);
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    await send('session.new', { capabilities: {} });
    await send('session.subscribe', { events: ['log.entryAdded'] });
    const context = (await send('browsingContext.getTree')).contexts[0].context;
    const target = { context };

    const page = {
      errors, // console errors and uncaught exceptions
      viewport: (w, h) => send('browsingContext.setViewport', { context, viewport: { width: w, height: h } }),
      goto: url => send('browsingContext.navigate', { context, url, wait: 'complete' }),
      /** Evaluate an expression (may be a promise) and return it as plain JSON. */
      async eval(expression) {
        const r = await send('script.evaluate', { expression: `(async()=>JSON.stringify(await (${expression})))()`, target, awaitPromise: true });
        if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
        return r.result.value === undefined ? undefined : JSON.parse(r.result.value);
      },
      async shot(file) {
        const { data } = await send('browsingContext.captureScreenshot', { context });
        await writeFile(file, Buffer.from(data, 'base64'));
      },
      /** Press one key, or a chord such as 'Control+o'. */
      async press(chord) {
        const keys = chord.split('+').map(k => KEYS[k] ?? k);
        const actions = [...keys.map(value => ({ type: 'keyDown', value })), ...[...keys].reverse().map(value => ({ type: 'keyUp', value }))];
        await send('input.performActions', { context, actions: [{ type: 'key', id: 'kb', actions }] });
      },
      async centre(selector) {
        const c = await page.eval(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
        if (!c) throw new Error(`no element matches ${selector}`);
        return c.map(Math.round);
      },
      async click(selector) { await page.drag(selector, selector); },
      /** Real pointer input: press on `from`, move to `to`, release. */
      async drag(from, to) {
        const [x1, y1] = await page.centre(from), [x2, y2] = await page.centre(to);
        await send('input.performActions', { context, actions: [{ type: 'pointer', id: 'mouse', actions: [
          { type: 'pointerMove', x: x1, y: y1 }, { type: 'pointerDown', button: 0 },
          { type: 'pointerMove', x: x2, y: y2, duration: from === to ? 0 : 80 }, { type: 'pointerUp', button: 0 }] }] });
      },
      /** Page-level overflow plus controls that are cut off horizontally. */
      layout: () => page.eval(`(()=>{const d=document.documentElement;return{viewport:[innerWidth,innerHeight],
        scrollX:d.scrollWidth-d.clientWidth,scrollY:d.scrollHeight-d.clientHeight,
        offscreen:[...document.querySelectorAll('button,input,select')].filter(e=>{const r=e.getBoundingClientRect();return r.width&&(r.right>innerWidth+1||r.left<-1)}).map(e=>e.getAttribute('aria-label')||e.textContent.trim()||e.tagName),
        unlabelled:[...document.querySelectorAll('button')].filter(e=>!e.textContent.trim()&&!e.getAttribute('aria-label')).length}})()`),
      close,
    };
    await page.viewport(width, height);
    return page;
  } catch (error) {
    await close();
    throw error;
  }
}
