// Loading a game / FEN / New while a review runs.
import { startServer, sleep, E, clearLog, procCount, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
import { readFileSync } from 'node:fs';
const server = await startServer({ port: 8473, engines: [['ok', E('ok')]] });
const ui = await openUi(server.url);
const { page } = ui;
const rec = (n, ok, d = '') => console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} ${n} ${d}`);
const pgn = (n) => readFileSync(`${QA}/pgn/${n}.pgn`, 'utf8');
const startReview = async () => {
  await page.click('#tab-review'); await ui.wait(200);
  if (await page.eval(`!document.querySelector('#review-again').hidden`)) await page.click('#review-again');
  await ui.setValue('#strength', '250000');
  await page.click('#review-run'); await ui.wait(1500);
};
const title = () => page.eval(`document.querySelector('#game-title').textContent`);
try {
  await ui.wait(1500);
  // 1. PGN load mid-review, then reload page
  await ui.loadPgn(pgn('random-long'));
  await startReview();
  const n0 = page.errors.length;
  await ui.loadPgn(pgn('morphy'));
  await ui.wait(800);
  const s1 = await ui.state();
  rec('open PGN during review: no exception', page.errors.length === n0, `errors=${JSON.stringify(page.errors.slice(n0))} title="${await title()}" status="${s1.status}" dialog=${s1.dialog}`);
  await page.shot(`${QA}/shots/${process.env.QA_RUN ?? 'run2'}/midreview-pgn.png`);
  await page.goto(server.url); await ui.wait(1500);
  rec('after reload, the game loaded during review is restored', (await title()).startsWith('Morphy'), `restored title="${await title()}"`);
  // 2. FEN load mid-review
  await startReview();
  const n1 = page.errors.length;
  await ui.loadFen('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1');
  await ui.wait(500);
  const s2 = await ui.state();
  rec('load valid FEN during review', !s2.dialog && page.errors.length === n1, `dialog=${JSON.stringify(s2.dialog)} errors=${JSON.stringify(page.errors.slice(n1))}`);
  await page.shot(`${QA}/shots/${process.env.QA_RUN ?? 'run2'}/midreview-fen.png`);
  await page.press('Escape');
  // 3. New game mid-review
  await ui.loadPgn(pgn('random-long'));
  await startReview();
  const n2 = page.errors.length;
  await page.click('#new'); await ui.wait(800);
  const s3 = await ui.state();
  rec('New game during review', page.errors.length === n2, `errors=${JSON.stringify(page.errors.slice(n2))} status="${s3.status}" moves="${await page.eval('document.querySelector("#review-moves").textContent.slice(0,60)')}"`);
  await ui.wait(1000);
  const s4 = await ui.state();
  rec('...state 1 s later', null, `status="${s4.status}" run=${await page.eval('document.querySelector("#review-run").textContent')}`);
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
console.log('console errors', JSON.stringify(page.errors));
await page.close(); await server.stop(); await sleep(800);
console.log('left', procCount('hostile.mjs'), procCount('remote-debugging-port 9471'));
