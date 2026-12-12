// (1) late legal info line slipping past the isready barrier, as seen in the UI; (2) Space after mouse clicks on buttons.
import { startServer, sleep, E, readLog, clearLog, procCount, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
import { readFileSync } from 'node:fs';
clearLog('latelegal'); clearLog('ok');
const server = await startServer({ port: 8473, engines: [['latelegal', E('latelegal')], ['ok', E('ok')]] });
const ui = await openUi(server.url);
const { page } = ui;
const rec = (n, ok, d = '') => console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} ${n} ${d}`);
try {
  await ui.wait(1500);
  await ui.loadPgn('[White "A"]\n[Black "B"]\n\n1. e4 *');
  await page.eval('(document.activeElement.blur(),1)');
  await page.press('End'); await ui.wait(800);
  await page.eval(readFileSync(`${QA}/lib/sampler.js`, 'utf8'));
  let hits = 0;
  for (let i = 0; i < 5; i++) {
    await page.press('Home'); await ui.wait(700);
    await page.press('End'); await ui.wait(700);
  }
  const samples = await page.eval('window.__samples');
  const bad = samples.filter((s) => s.score === '#1' || s.chips.includes('#1'));
  rec('UI shows stale "#1" (late legal line) at the new position', bad.length === 0 ? true : false,
    `${bad.length} of ${samples.length} snapshots; e.g. ${JSON.stringify(bad[0] ?? null)}; durations: transient until the next depth line`);
  // ---- Space after mouse clicks
  await ui.loadPgn(readFileSync(`${QA}/pgn/morphy.pgn`, 'utf8'));
  await page.press('Escape');
  await page.eval('(document.activeElement.blur(),1)');
  await page.press('Home'); await ui.wait(500);
  for (const id of ['next', 'flip', 'fen']) {
    const before = await ui.state();
    await page.click(`#${id}`); await ui.wait(300);
    if (id === 'fen') { await page.press('Escape'); await ui.wait(200); }
    const mid = await ui.state();
    const focused = await page.eval('document.activeElement?.id || document.activeElement?.tagName');
    await page.press('Space'); await ui.wait(500);
    const after = await ui.state();
    rec(`Space after mouse click on #${id}`, (after.toggle !== mid.toggle) && !after.dialog,
      `focused=${focused}; toggle ${mid.toggle} -> ${after.toggle}; current move ${mid.cur} -> ${after.cur}; dialog=${after.dialog}`);
    await page.press('Escape');
    await page.eval('(document.activeElement.blur(),1)');
    if (after.toggle === 'Resume') { await page.press('Space'); await ui.wait(300); }
  }
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
console.log('console errors', JSON.stringify(page.errors));
await page.close(); await server.stop(); await sleep(800);
console.log('left', procCount('hostile.mjs'), procCount('remote-debugging-port 9471'));
