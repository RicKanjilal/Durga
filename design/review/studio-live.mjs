// Design check against a real engine (1 thread). Run under the light lock, with a frozen binary:
//   tools/lightlock iris:design-live node --experimental-websocket design/review/studio-live.mjs <outdir> [engine-binary]
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launch } from './bidi.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.argv[2] ?? '/tmp';
const PORT = 8397;
const binary = process.argv[3] ?? `${here}../../bench/bin/durga-v0.1-rc2`;
const server = spawn('node', [`${here}../../studio/server/main.js`, '--port', String(PORT), '--engine', `Durga=${binary}`], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve, reject) => { server.stdout.on('data', d => { process.stdout.write(d); if (String(d).includes('http://')) resolve(); }); server.on('exit', () => reject(new Error('server exited'))); });
const page = await launch();
const wait = ms => page.eval(`new Promise(r=>setTimeout(r,${ms}))`);
const state = () => page.eval(`({name:document.querySelector('#engine-name').textContent,config:document.querySelector('#engine-config').textContent,
  score:score.textContent,depth:depth.textContent,nodes:nodes.textContent,speed:speed.textContent,
  lines:[...document.querySelectorAll('#lines .pv')].map(e=>e.textContent.slice(0,70)),
  clipped:[...document.querySelectorAll('.stat b,.score')].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.id),
  geometry:[...document.querySelectorAll('#view-analyse .card, #lines .pv')].map(e=>{const r=e.getBoundingClientRect();return Math.round(r.top)+':'+Math.round(r.height)}).join(' ')})`);
const fen = async text => {
  await page.click('#fen'); await page.eval(`(document.querySelector('.dialog input').value=${JSON.stringify(text)},1)`);
  await page.eval(`([...document.querySelectorAll('.dialog button')].find(b=>b.textContent==='Load').click(),1)`);
};
const pgn = async text => {
  await page.click('#open'); await page.eval(`(document.querySelector('.dialog textarea').value=${JSON.stringify(text)},1)`);
  await page.eval(`([...document.querySelectorAll('.dialog button')].find(b=>b.textContent==='Load').click(),1)`);
};
async function review(label, text, budget) {
  await pgn(text); await wait(300);
  await page.click('#tab-review'); await page.eval(`(document.querySelector('#strength')&&(document.querySelector('#strength').value='250000'),1)`);
  await page.click('#review-run');
  for (let i = 0; i < budget; i++) { await wait(1000); if (await page.eval(`/^Reviewed/.test(document.querySelector('#status').textContent)`)) break; }
  await page.press('n'); await wait(500);
  console.log(label, JSON.stringify(await page.eval(`({status:document.querySelector('#status').textContent,title:document.querySelector('#compare-title').textContent,
    compare:document.querySelector('#compare').innerText.replace(/\\n+/g,' | '),summary:document.querySelector('#summary').innerText.replace(/\\s+/g,' ')})`)));
  await page.shot(`${out}/${label}.png`);
}
try {
  await page.goto(`http://127.0.0.1:${PORT}/`); await wait(1500);
  await page.press('t');
  await fen('rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10');
  const shapes = new Set();
  for (let i = 0; i < 12; i++) { await wait(500); shapes.add((await state()).geometry); }
  console.log('middlegame', JSON.stringify(await state()));
  console.log('distinct layouts while searching:', shapes.size);
  await page.shot(`${out}/live-middlegame.png`);
  await fen('4k3/8/8/8/8/8/8/3QK3 b - - 0 1'); await wait(1500);
  console.log('black to move, white a queen up (score must favour White):', JSON.stringify(await state()));
  await fen('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1'); await wait(1500);
  console.log('mate in one', JSON.stringify(await state()));
  await page.shot(`${out}/live-mate.png`);
  await review('scholar', '1.e4 e5 2.Qh5 Nc6 3.Bc4 Nf6 4.Qxf7# 1-0', 20);
  await page.click('#tab-analyse');
  await review('opera', '1.e4 e5 2.Nf3 d6 3.d4 Bg4 4.dxe5 Bxf3 5.Qxf3 dxe5 6.Bc4 Nf6 7.Qb3 Qe7 8.Nc3 c6 9.Bg5 b5 10.Nxb5 cxb5 11.Bxb5+ Nbd7 12.O-O-O Rd8 13.Rxd7 Rxd7 14.Rd1 Qe6 15.Bxd7+ Nxd7 16.Qb8+ Nxb8 17.Rd8# 1-0', 45);
  console.log('console errors:', JSON.stringify(page.errors));
} catch (error) {
  console.log('SCRIPT STOPPED:', error.message);
} finally {
  await page.close();
  server.kill('SIGTERM');
}
