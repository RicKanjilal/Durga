// Failure states, persistence, save and drop. Starts its own server per engine mode.
//   node --experimental-websocket design/review/studio-states.mjs [outdir]
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './bidi.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.argv[2] ?? tmpdir();
const scratch = await mkdtemp(join(tmpdir(), 'studio-states-'));
const PORT = 8398;
const only = process.argv[3];

async function withStudio(mode, run) {
  if (only && only !== mode) return;
  const wrapper = join(scratch, `stub-${mode}`);
  await writeFile(wrapper, `#!/bin/sh\nSTUB_MODE=${mode} exec node ${here}stub-engine.mjs\n`);
  await chmod(wrapper, 0o755);
  const server = spawn('node', [`${here}../../studio/server/main.js`, '--port', String(PORT), '--engine', `Stub=${wrapper}`], { stdio: 'pipe' });
  await new Promise((resolve, reject) => { server.stdout.on('data', d => String(d).includes('http://') && resolve()); server.on('exit', () => reject(new Error('server exited'))); });
  const page = await launch();
  const wait = ms => page.eval(`new Promise(r=>setTimeout(r,${ms}))`);
  const state = () => page.eval(`({status:document.querySelector('#status').textContent,dot:document.querySelector('#status-dot').className,
    restart:!document.querySelector('#restart').hidden,name:document.querySelector('#engine-name').textContent,
    moves:[...document.querySelectorAll('#moves .mv')].map(e=>e.textContent).join(' ')})`);
  const log = async label => console.log(`${mode}/${label}`.padEnd(22), JSON.stringify(await state()));
  try {
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await run({ page, wait, log });
    console.log(`${mode} console errors:`, JSON.stringify(page.errors));
  } catch (error) {
    console.log(`${mode} SCRIPT STOPPED:`, error.message);
  } finally {
    await page.close();
    server.kill('SIGTERM');
    await new Promise(r => server.once('exit', r));
  }
}
const sq = s => `#board [data-sq="${s}"], #board [data-sq="${'abcdefgh'.indexOf(s[0]) + 8 * (s[1] - 1)}"]`;

await withStudio('crash', async ({ page, wait, log }) => {
  await wait(1200); await log('loaded'); await page.shot(join(out, 'crash.png'));
  await page.click(sq('e2')); await page.click(sq('e4')); await wait(300); await log('board still usable');
});
await withStudio('mute', async ({ page, wait, log }) => { await wait(1000); await log('1s'); await wait(5500); await log('6.5s'); await page.shot(join(out, 'mute.png')); });
await withStudio('deaf', async ({ page, wait, log }) => {
  await wait(1200); await page.click('#engine-toggle'); await wait(1000); await log('stop +1s'); await wait(5000); await log('stop +6s'); await page.shot(join(out, 'deaf.png'));
});
await withStudio('ok', async ({ page, wait, log }) => {
  await wait(1000);
  for (const s of ['e2', 'e4', 'e7', 'e5']) await page.click(sq(s));
  await wait(400);
  await page.eval(`(()=>{const make=URL.createObjectURL;URL.createObjectURL=b=>{window.__blob=b;return make(b)};HTMLAnchorElement.prototype.click=function(){window.__name=this.download};return 1})()`);
  await page.click('#save'); await wait(300);
  console.log('save', JSON.stringify(await page.eval(`window.__blob?(async()=>({name:__name,text:await __blob.text()}))():null`)));
  await page.goto(`http://127.0.0.1:${PORT}/`); await wait(1200); await log('after reload');
  await page.eval(`(()=>{const d=new DataTransfer();d.items.add(new File(['[White "A"]\\n[Black "B"]\\n\\n1. d4 d5 2. c4 *\\n'],'x.pgn'));
    window.dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));return 1})()`);
  await wait(600); await log('after drop');
  await page.click('#open'); await page.eval(`(document.querySelector('.dialog textarea').value='1. e4 e5 2. Nf3 Nc6 3. Nxz9 *',1)`);
  await page.eval(`([...document.querySelectorAll('.dialog button')].find(b=>b.textContent==='Load').click(),1)`); await wait(500);
  console.log('bad pgn dialog', JSON.stringify(await page.eval(`document.querySelector('.dialog')?.innerText??null`))); await page.shot(join(out, 'badpgn.png'));
});
