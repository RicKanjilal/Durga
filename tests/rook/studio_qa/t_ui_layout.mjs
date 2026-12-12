// Shortcuts, themes, layouts.
import { startServer, sleep, E, procCount, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
import { runReview, INTERCEPT } from './lib/review_ui.mjs';
import { readFileSync } from 'node:fs';
const server = await startServer({ port: 8473, engines: [['ok', E('ok')]] });
const ui = await openUi(server.url);
const { page } = ui;
const rec = (n, ok, d = '') => console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} ${n} ${d}`);
const q = (js) => page.eval(js);
try {
  await ui.wait(1200);
  await ui.loadPgn(readFileSync(`${QA}/pgn/morphy.pgn`, 'utf8'));
  await q('(document.activeElement.blur(),1)');
  await page.press('Home'); await page.press('ArrowRight'); await page.press('ArrowRight'); await ui.wait(800);
  const arrows = () => q(`document.querySelectorAll('#board svg.arrows path').length`);
  const a0 = await arrows(); await page.press('a'); await ui.wait(150); const a1 = await arrows(); await page.press('a'); await ui.wait(400); const a2 = await arrows();
  rec('A toggles arrows', a0 > 0 && a1 === 0 && a2 > 0, `${a0} -> ${a1} -> ${a2}`);
  const th = () => q('document.documentElement.dataset.theme');
  const t0 = await th(); await page.press('t'); const t1 = await th(); await page.press('t');
  rec('T toggles theme', t0 !== t1, `${t0} -> ${t1}`);
  await page.press('f'); const fl = await q(`document.querySelector('#evalbar').classList.contains('flipped')`); await page.press('f');
  rec('F flips board and eval bar', fl);
  await page.press('?'); await ui.wait(150); const sheet = (await ui.state()).dialog; await page.press('Escape'); await ui.wait(100);
  rec('? shows shortcut sheet, Esc closes', !!sheet && !(await ui.state()).dialog, sheet?.slice(0, 60));
  await page.press('Control+o'); await ui.wait(150); const od = (await ui.state()).dialog; await page.press('Escape');
  rec('Ctrl+O opens PGN dialog', od?.startsWith('Open PGN'));
  await q(INTERCEPT); await q('(document.activeElement.blur(),1)'); await page.press('Control+s'); await ui.wait(300);
  rec('Ctrl+S saves', await q('window.__saved.length') > 0, await q('window.__lastDownload'));
  // typing in a field: f/t/a must not fire
  await page.click('#fen'); await ui.wait(150);
  const th2 = await th();
  for (const k of ['f', 't', 'a', 'ArrowLeft', 'n']) await page.press(k);
  const fl2 = await q(`document.querySelector('#evalbar').classList.contains('flipped')`);
  rec('shortcuts ignored while typing in FEN field', (await th()) === th2 && !fl2, `input now ends with "${(await q(`document.querySelector('.dialog input').value`)).slice(-6)}"`);
  await page.press('Escape');
  // Escape closes dialog, then arrows step moves
  await q('(document.activeElement.blur(),1)');
  const c0 = (await ui.state()).cur; await page.press('ArrowRight'); await ui.wait(100); const c1 = (await ui.state()).cur;
  rec('arrow keys step after dialog closed', c0 !== c1, `${c0} -> ${c1}`);
  // pointer move on board then ArrowLeft
  await page.press('End'); await ui.wait(200);
  // layouts
  await runReview(ui, { strength: '250000' });
  for (const theme of ['dark', 'light']) {
    if ((await th()) !== theme) { await q('(document.activeElement.blur(),1)'); await page.press('t'); }
    for (const view of ['analyse', 'review']) {
      await page.click(`#tab-${view}`); await ui.wait(300);
      for (const [w, h] of [[1440, 900], [1280, 800], [1024, 768], [390, 844]]) {
        await page.viewport(w, h); await ui.wait(350);
        const l = await page.layout();
        const overlap = await q(`(()=>{const s=document.querySelector('#status').getBoundingClientRect();const p=document.querySelector('#view-${view}').getBoundingClientRect();return {statusTop:Math.round(s.top),panelBottom:Math.round(p.bottom),statusVisible:s.bottom<=innerHeight+1}})()`);
        const bad = l.scrollX > 0 || (w >= 1280 && l.scrollY > 0) || l.offscreen.length || l.unlabelled;
        rec(`layout ${theme} ${view} ${w}x${h}`, bad ? false : true, JSON.stringify({ ...l, ...overlap }));
        await page.shot(`${QA}/shots/${process.env.QA_RUN ?? 'run2'}/layout-${theme}-${view}-${w}.png`);
      }
      await page.viewport(1440, 900);
    }
  }
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
console.log('console errors', JSON.stringify(page.errors));
await page.close(); await server.stop(); await sleep(800);
console.log('left', procCount('hostile.mjs'), procCount('remote-debugging-port 9471'));
