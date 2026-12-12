// Stale-output + POV checks with the instrumented hostile "ok" engine (score = 10*ply+7, side-to-move view).
import { startServer, sleep, E, readLog, clearLog, procCount, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
import { readFileSync } from 'node:fs';
const server = await startServer({ port: 8473, engines: [['ok', E('ok')]] });
clearLog('ok');
const ui = await openUi(server.url);
const { page } = ui;
const results = [];
const rec = (n, ok, d = '') => { results.push([n, ok, d]); console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} ${n} ${d}`); };
const num = (t) => Number(t.replace('−', '-').replace('+', ''));
try {
  await ui.wait(1500);
  await ui.loadPgn(readFileSync(`${QA}/pgn/random-long.pgn`, 'utf8'));
  await page.press('Home'); await ui.wait(800);
  await page.eval(readFileSync(`${QA}/lib/sampler.js`, 'utf8'));
  const send = (actions) => page.eval('1').then(() => null) && ui.page.eval('1');
  // patterns of key presses with varying gaps
  const press = async (key, n, gap) => { for (let i = 0; i < n; i++) { await page.press(key); if (gap) await ui.wait(gap); } };
  await press('ArrowRight', 40, 0); await ui.wait(1200);
  await press('ArrowLeft', 25, 0); await ui.wait(1200);
  for (const gap of [30, 70, 90, 120, 200]) { await press('ArrowRight', 8, gap); await press('ArrowLeft', 5, gap); }
  await ui.wait(1000);
  await press('End', 1, 0); await ui.wait(700); await press('Home', 1, 0); await ui.wait(700);
  const samples = await page.eval('window.__samples');
  let bad = [];
  for (const s of samples) {
    const sign = s.ply % 2 ? -1 : 1;
    if (s.score !== '–') {
      const want = sign * (10 * s.ply + 7) / 100;
      if (Math.abs(num(s.score) - want) > 1e-9) bad.push(['score', s]);
    }
    s.chips.forEach((c, i) => { if (c !== '–' && Math.abs(num(c) - sign * (10 * s.ply + 7 - i) / 100) > 1e-9) bad.push(['chip', s]); });
    if (s.illegalArrows.length) bad.push(['arrow', s]);
  }
  rec(`stale output during rapid navigation (${samples.length} DOM snapshots)`, bad.length === 0, bad.slice(0, 4).map(([k, s]) => `${k}: ply ${s.ply} score ${s.score} chips ${s.chips} arrows ${s.arrows}`).join(' || '));
  const log = readLog('ok');
  rec('no position/go during search while navigating', !log.includes('VIOLATION'), `go count ${(log.match(/> go/g) ?? []).length}`);
  rec('engine processes', procCount('hostile.mjs ok') === 1, String(procCount('hostile.mjs ok')));
  console.log('final', JSON.stringify(await ui.state()));
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
console.log('console errors', JSON.stringify(page.errors));
await page.close(); await server.stop(); await sleep(800);
console.log('left', procCount('hostile.mjs'), procCount('remote-debugging-port 9471'));
