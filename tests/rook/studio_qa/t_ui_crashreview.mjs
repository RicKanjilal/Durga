// Engine crash during a review; Restart afterwards.
import { startServer, sleep, E, procCount, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
import { HARVEST } from './lib/review_ui.mjs';
import { readFileSync } from 'node:fs';
const server = await startServer({ port: 8473, engines: [['crashmid', E('crashmid')], ['ok', E('ok')]] });
const ui = await openUi(server.url);
const { page } = ui;
const rec = (n, ok, d = '') => console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} ${n} ${d}`);
try {
  await ui.wait(1500);
  await ui.loadPgn(readFileSync(`${QA}/pgn/morphy.pgn`, 'utf8'));
  await page.click('#tab-review'); await ui.wait(300);
  // crashmid crashes 400 ms after every go; review positions take longer than that (nodes budget 250k)
  await ui.setValue('#strength', '4000000');
  await page.click('#review-run'); await ui.wait(1500);
  const h = await page.eval(HARVEST); const s = await ui.state();
  rec('engine crash during review', s.status === 'Engine stopped unexpectedly.' && s.restart && h.runText === 'Review game', `status="${s.status}" restart=${s.restart} run="${h.runText}" partial moves=${h.moves.length}`);
  await page.shot(`${QA}/shots/${process.env.QA_RUN ?? 'run2'}/crash-during-review.png`);
  await page.click('#restart'); await ui.wait(300);
  const s2 = await ui.state();
  rec('restart after crash in review tab', null, `status="${s2.status}" procs=${procCount('hostile.mjs crashmid')}`);
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
console.log('console errors', JSON.stringify(page.errors));
await page.close(); await server.stop(); await sleep(800);
console.log('left', procCount('hostile.mjs'), procCount('remote-debugging-port 9471'));
