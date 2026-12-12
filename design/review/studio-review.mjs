// Drives the running Studio through the DESIGN.md checklist.
// 1) node studio/server/main.js --port 8399 --engine "Stub=$PWD/design/review/stub-engine.mjs"
// 2) node --experimental-websocket design/review/studio-review.mjs [outdir]
import { launch } from './bidi.mjs';
const out = process.argv[2] ?? '/tmp', base = 'http://127.0.0.1:8399/';
const page = await launch();
const wait = (ms = 500) => page.eval(`new Promise(r=>setTimeout(r,${ms}))`);
const state = label => page.eval(`({
  score:score.textContent, status:document.querySelector('#status').textContent,
  arrows:document.querySelectorAll('.arrows g, .arrows path').length, targets:document.querySelectorAll('.sq.target').length,
  moves:[...document.querySelectorAll('#moves .mv')].map(e=>e.textContent).join(' ').slice(0,160),
  focus:document.activeElement?.id||document.activeElement?.tagName,
  dialog:document.querySelector('.dialog')?.innerText.replace(/\\n+/g,' | ').slice(0,300)??null})`)
  .then(s => console.log(label.padEnd(18), JSON.stringify(s)));
const sq = s => `#board [data-sq="${s}"], #board [data-sq="${'abcdefgh'.indexOf(s[0]) + 8 * (s[1] - 1)}"]`;
const shot = name => page.shot(`${out}/${name}.png`);
const byText = async (scope, text) => {
  await page.eval(`([...document.querySelectorAll('${scope} button')].find(b=>b.textContent.trim()===${JSON.stringify(text)}).id='rv-target',1)`);
  await page.click('#rv-target');
  await page.eval(`(document.querySelector('#rv-target')?.removeAttribute('id'),1)`);
};
const setValue = (selector, value) => page.eval(`(document.querySelector('${selector}').value=${JSON.stringify(value)},1)`);
const loadFen = async fen => { await page.click('#fen'); await setValue('.dialog input', fen); await byText('.dialog', 'Load'); await wait(); };
try {
  await page.goto(base); await wait(1200); await state('start');
  await page.click(sq('e2')); await state('select e2'); await shot('01-selected');
  await page.click(sq('e4')); await wait(); await state('after e4'); await shot('02-after-e4');
  await page.drag(sq('g8'), sq('f6')); await wait(); await state('drag Nf6');
  await page.press('ArrowLeft'); await wait(); await state('left');
  await page.click(sq('e7')); await page.click(sq('e5')); await wait(); await state('variation e5'); await shot('03-variation');
  await page.press('Home'); await wait(300); await state('home');
  await page.press('End'); await wait(300); await state('end');
  await page.press('f'); await wait(300); await shot('04-flipped'); await page.press('f');
  await page.press('Space'); await wait(); await state('space (stop)'); await shot('05-stopped');
  await page.press('Space'); await wait(); await state('space (resume)');
  await page.press('?'); await wait(200); await state('shortcuts'); await shot('06-shortcuts'); await page.press('Escape');
  await page.click('#fen'); await setValue('.dialog input', 'nonsense'); await byText('.dialog', 'Load'); await state('bad fen'); await shot('07-bad-fen'); await page.press('Escape');
  await loadFen('8/4P1k1/8/8/8/8/6K1/8 w - - 0 1');
  await page.click(sq('e7')); await page.click(sq('e8')); await wait(300); await shot('08-promotion'); await page.press('Escape'); await state('promo cancelled');
  await loadFen('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3'); await state('checkmate'); await shot('09-mate');
  await page.click('#settings'); await wait(300); await shot('10-settings'); await page.press('Escape');
  await page.click('#open');
  await setValue('.dialog textarea', '[White "Morphy"]\n[Black "Duke Karl"]\n[Result "1-0"]\n\n1.e4 e5 2.Nf3 d6 3.d4 Bg4 4.dxe5 Bxf3 5.Qxf3 dxe5 6.Bc4 Nf6 7.Qb3 Qe7 8.Nc3 c6 9.Bg5 b5 10.Nxb5 cxb5 11.Bxb5+ Nbd7 12.O-O-O Rd8 13.Rxd7 Rxd7 14.Rd1 Qe6 15.Bxd7+ Nxd7 16.Qb8+ Nxb8 17.Rd8# 1-0');
  await byText('.dialog', 'Load'); await wait(); await state('pgn loaded'); await shot('11-pgn');
  await page.click('#tab-review'); await wait(300); await shot('12-review-intro');
  await setValue('#strength', '250000'); await page.click('#review-run'); await wait(600); await shot('13-reviewing'); await wait(5000);
  await state('reviewed'); await shot('14-reviewed');
  await page.press('n'); await wait(400); await shot('15-critical');
  await page.press('t'); await wait(400); await shot('16-other-theme');
  console.log('layout 1440', JSON.stringify(await page.layout()));
  for (const [w, h] of [[1280, 800], [1024, 768], [390, 844]]) {
    await page.viewport(w, h); await wait(300); console.log('layout', w, JSON.stringify(await page.layout())); await shot(`17-review-${w}`);
  }
} catch (error) {
  console.log('SCRIPT STOPPED:', error.message);
} finally {
  console.log('console errors:', JSON.stringify(page.errors));
  await page.close();
}
