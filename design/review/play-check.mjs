// Design check of Play mode (layout, copy, states) on its own server, never the user's.
//   tools/lightlock iris:play-check node --experimental-websocket design/review/play-check.mjs <outdir> [engine-binary]
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launch } from './bidi.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.argv[2] ?? '/tmp';
const PORT = 8397;
const binary = process.argv[3] ?? `${here}../../bench/bin/durga-v0.1-rc2`;
const server = spawn('node', [`${here}../../studio/server/main.js`, '--port', String(PORT), '--engine', `Check=${binary}`], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve, reject) => { server.stdout.on('data', d => { if (String(d).includes('http://')) resolve(); }); server.on('exit', () => reject(new Error('server exited'))); });
const page = await launch();
const wait = ms => page.eval(`new Promise(r=>setTimeout(r,${ms}))`);
const sq = name => `[data-sq="${(Number(name[1]) - 1) * 8 + name.charCodeAt(0) - 97}"]`;
const move = async (from, to) => { await page.click(sq(from)); await page.click(sq(to)); };
const set = (id, value) => page.eval(`(document.getElementById(${JSON.stringify(id)}).value=${JSON.stringify(value)},1)`);
const state = () => page.eval(`(()=>{const t=s=>(document.querySelector(s)?.textContent||'').trim();const vis=s=>{const e=document.querySelector(s);return !!e&&e.getBoundingClientRect().width>0&&getComputedStyle(e).visibility!=='hidden'};
  return{status:t('#status'),top:t('#player-top'),bottom:t('#player-bottom'),header:t('#engine-name')+' | '+t('#engine-config'),
  evalbarVisible:vis('.evalbar')||vis('#evalbar'),arrows:document.querySelector('svg.arrows').querySelectorAll('line,path,polygon').length,
  buttons:[...document.querySelectorAll('#view-play button')].filter(b=>b.getBoundingClientRect().width).map(b=>b.textContent.trim()+(b.disabled?' (off)':'')),
  moves:t('#play-moves').slice(0,80)}})()`);
const report = async (label, shot = true) => {
  console.log(label, JSON.stringify(await state()));
  console.log(label, 'layout', JSON.stringify(await page.layout()));
  if (shot) await page.shot(`${out}/${label}.png`);
};
try {
  await page.goto(`http://127.0.0.1:${PORT}/`); await wait(1500);
  await page.click('#tab-play'); await wait(400);
  await report('1-setup');
  await set('play-side', 'b'); await set('play-level', 'd4');
  await page.click('#play-start'); await wait(1500);
  await report('2-black-engine-moved');
  await set('play-side', 'w'); await set('play-level', 't3');
  await page.click('#play-start'); await wait(500);
  await move('e2', 'e4'); await wait(700);
  await report('3-thinking');
  await wait(3200);
  await report('4-your-turn');
  await page.press('ArrowLeft'); await wait(300);
  await report('5-earlier-move', false);
  await page.press('ArrowRight'); await wait(300);
  await page.click('#play-resign'); await wait(500);
  await report('6-resigned');
  await page.viewport(1024, 768); await wait(500);
  await report('7-1024');
  await page.viewport(390, 844); await wait(500);
  await report('8-390');
  await page.viewport(1440, 900); await wait(300);
  await page.click('#tab-analyse'); await page.click('#fen'); await wait(300);
  await page.eval(`(document.querySelector('.dialog input').value='6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1',1)`);
  await page.eval(`([...document.querySelectorAll('.dialog button')].find(b=>b.textContent==='Load').click(),1)`); await wait(500);
  await page.click('#tab-play'); await wait(300);
  await page.eval(`(document.getElementById('play-from-here').checked=true,1)`);
  await set('play-side', 'w'); await set('play-level', 'd1');
  await page.click('#play-start'); await wait(500);
  await move('a1', 'a8'); await wait(800);
  await report('9-mate');
  await page.press('t'); await wait(300);
  await page.shot(`${out}/10-light.png`);
  console.log('console errors:', JSON.stringify(page.errors));
} catch (error) {
  console.log('SCRIPT STOPPED:', error.message);
} finally {
  await page.close();
  server.kill('SIGTERM');
}
