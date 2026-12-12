// PGN import/export through the UI: errors, round trip with variations/comments, 1000-game file, drag and drop.
import { startServer, sleep, E, readLog, clearLog, procCount, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
import { savePgn } from './lib/review_ui.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
const server = await startServer({ port: 8473, engines: [['ok', E('ok')]] });
const ui = await openUi(server.url);
const { page } = ui;
const rec = (n, ok, d = '') => console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} ${n} ${d}`);
const pgn = (n) => readFileSync(`${QA}/pgn/${n}.pgn`, 'utf8');
const moves = () => page.eval(`document.querySelector('#moves').innerText.replace(/\\s+/g,' ').slice(0,300)`);
try {
  await ui.wait(1200);
  // errors
  for (const [label, text] of [
    ['illegal SAN mid-game', '[White "X"]\n\n1. e4 e5 2. Nf3 Nxz9 3. Bc4 *'],
    ['illegal but well-formed move', '1. e4 e5 2. Ke3 *'],
    ['garbage text', 'hello world this is not pgn'],
    ['empty game *', '*'],
    ['unterminated comment', '1. e4 {never closed e5 2. Nf3 *'],
    ['unbalanced variation', '1. e4 (1. d4 d5 2. c4 *'],
    ['FEN header invalid', '[SetUp "1"]\n[FEN "8/8/8/8/8/8/8/8 w - - 0 1"]\n\n1. e4 *'],
    ['Chess960 variant', '[Variant "Chess960"]\n[FEN "bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w HFhf - 0 1"]\n\n1. e4 *'],
    ['castling as 0-0 and e.p.', '1. e4 Nf6 2. e5 d5 3. exd6 e.p. e6 4. Nf3 Be7 5. Bc4 0-0 6. 0-0 *'],
    ['null move --', '1. e4 -- 2. d4 *'],
    ['lowercase piece / long algebraic', '1. e2-e4 e7-e5 2. Ng1-f3 *'],
  ]) {
    await ui.loadPgn(text); await ui.wait(300);
    const s = await ui.state();
    rec(`PGN ${label}`, null, `dialog=${JSON.stringify(s.dialog)} moves="${(await moves()).slice(0, 90)}"`);
    if (s.dialog?.includes('Load the moves')) { await ui.byText('.dialog', 'Load the moves up to there'); await ui.wait(300); rec(`  partial load`, null, `moves="${(await moves()).slice(0, 80)}"`); }
    await page.press('Escape');
  }
  // round trip
  await ui.loadPgn(pgn('variations'));
  await ui.wait(300);
  rec('variations shown in move list', null, await moves());
  const saved = await savePgn(ui);
  writeFileSync(`${QA}/logs/${process.env.QA_RUN ?? 'run2'}/roundtrip-variations.pgn`, saved.text ?? '');
  rec('Save PGN produced text', !!saved.text, `file=${saved.name}`);
  // 1000 games
  const t0 = Date.now();
  await page.click('#open'); await ui.setValue('.dialog textarea', pgn('db1000')); await ui.byText('.dialog', 'Load');
  await ui.wait(300);
  const picker = await page.eval(`({title: document.querySelector('.dialog h2')?.textContent, items: document.querySelectorAll('.dialog li').length})`);
  rec('1000-game paste -> picker', picker.items === 1000, `${JSON.stringify(picker)} in ${Date.now() - t0}ms`);
  await page.eval(`(document.querySelectorAll('.dialog li button')[499].click(), 1)`); await ui.wait(500);
  rec('pick game 500', null, `title="${await page.eval('document.querySelector("#game-title").textContent')}"`);
  // drag and drop a file
  const n0 = page.errors.length;
  const dropped = await page.eval(`(async () => {
    const dt = new DataTransfer();
    dt.items.add(new File([${JSON.stringify(pgn('morphy'))}], 'morphy.pgn', { type: 'application/x-chess-pgn' }));
    window.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    const over = document.body.classList.contains('dragover');
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 500));
    return { over, after: document.body.classList.contains('dragover'), title: document.querySelector('#game-title').textContent };
  })()`);
  rec('drag and drop a .pgn file', dropped.title.startsWith('Morphy'), JSON.stringify(dropped));
  // drop non-file drag
  const txt = await page.eval(`(async () => { const dt = new DataTransfer(); dt.setData('text/plain', '1. e4 *');
    const ev = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }); window.dispatchEvent(ev); return ev.defaultPrevented; })()`);
  rec('drop of plain text (not a file) is ignored by Studio', null, `defaultPrevented=${txt}`);
  // big file > 5MB via drop
  const big = await page.eval(`(async () => { const dt = new DataTransfer(); dt.items.add(new File(['x'.repeat(5_100_000)], 'big.pgn'));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); await new Promise(r=>setTimeout(r,300));
    return document.querySelector('.dialog')?.innerText.replace(/\\n+/g,' | ') ?? null; })()`);
  rec('drop of >5 MB file', null, big);
  await page.press('Escape');
  // PGN with markup in headers/comments
  await ui.loadPgn('[White "<img src=x onerror=alert(1)>"]\n[Black "</script><b>x</b>"]\n\n{<script>alert(2)</script>} 1. e4 {<i>hi</i>} *');
  const inj = await page.eval(`({imgs: document.querySelectorAll('img').length, scripts: [...document.scripts].filter(s=>!s.src).length, title: document.querySelector('#game-title').textContent})`);
  rec('markup in PGN headers/comments rendered as text', inj.imgs === 0 && inj.scripts === 0, JSON.stringify(inj));
  console.log('errors during PGN tests', JSON.stringify(page.errors.slice(n0)));
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
console.log('console errors', JSON.stringify(page.errors));
await page.close(); await server.stop(); await sleep(800);
console.log('left', procCount('hostile.mjs'), procCount('remote-debugging-port 9471'));
