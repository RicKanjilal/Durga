// Drives the real UI in headless Firefox against a real engine.
//   npm run e2e     (ENGINE=/path/to/uci-engine to pick another engine)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createRegistry } from '../../server/registry.js';
import { createStudioServer } from '../../server/server.js';
import { launch, FIREFOX } from './firefox.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const ENGINE =
  process.env.ENGINE ??
  ['engine/build/durga', 'baseline/cpp/monstrosity'].map((p) => path.join(root, p)).find((p) => existsSync(p)) ??
  '';
const SHOTS = path.join(here, 'shots');
const skip = !FIREFOX || !existsSync(ENGINE) ? 'needs Firefox and an engine binary' : false;

let studio;
let page;
let url;

before(async () => {
  if (skip) return;
  const crasher = { name: 'Crasher', path: path.join(here, '../fake-engine.js'), args: ['crash'] };
  studio = createStudioServer(
    createRegistry({ extra: [{ name: 'Test engine', path: ENGINE }, crasher], config: null, defaults: false }),
  );
  url = `http://127.0.0.1:${await studio.listen(0)}/`;
  page = await launch();
  await page.goto(url);
});

after(async () => {
  await page?.close();
  await studio?.close();
});

const sq = (name) => `#board [data-sq="${(Number(name[1]) - 1) * 8 + name.charCodeAt(0) - 97}"]`;
const text = (selector) => page.evaluate(`document.querySelector('${selector}').textContent`);
const moves = () => page.evaluate(`[...document.querySelectorAll('#moves .mv')].map((b) => b.textContent)`);
const searching = () => page.waitFor(`document.querySelector('#status').textContent.startsWith('Analysing') && document.querySelector('#depth').textContent !== '–'`);
const clickButton = (label) =>
  page.evaluate(`[...document.querySelectorAll('.dialog button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
const setFen = async (fen) => {
  await page.click('#fen');
  await page.evaluate(`document.querySelector('.dialog input').value = ${JSON.stringify(fen)}`);
  await clickButton('Load');
};

test('loads, connects and analyses the start position', { skip }, async () => {
  await searching();
  assert.equal(await page.evaluate(`document.querySelectorAll('#board img').length`), 32);
  await page.waitFor(`document.querySelectorAll('#board .arrows path').length >= 1`);
  assert.match(await text('#score'), /^[+−]?\d+\.\d\d$/);
});

test('click and drag moves; keyboard navigation', { skip }, async () => {
  await page.click(sq('e2'));
  assert.equal(await page.evaluate(`document.querySelectorAll('#board .sq.target').length`), 2);
  await page.click(sq('e4'));
  await page.drag(sq('e7'), sq('e5'));
  await page.drag(sq('g1'), sq('g5')); // illegal: snaps back
  assert.deepEqual(await moves(), ['e4', 'e5']);
  await page.key('ArrowLeft');
  assert.equal(await page.evaluate(`document.querySelectorAll('#board .sq.last').length`), 2);
  await page.drag(sq('c7'), sq('c5')); // a different reply creates a variation
  assert.equal(await page.evaluate(`document.querySelectorAll('#moves .var').length`), 1);
  assert.deepEqual(await moves(), ['e4', 'e5', '1… c5']);
  await searching();
});

test('black to move: score is shown from White\'s side', { skip }, async () => {
  await setFen('4k3/8/8/8/8/8/8/QQQ1K3 b - - 0 1');
  await page.waitFor(`/^(\\+|#\\d)/.test(document.querySelector('#score').textContent)`);
  await page.key('f');
  assert.match(await text('#player-top'), /White/);
  await page.key('f');
});

test('promotion picker never auto-queens', { skip }, async () => {
  await setFen('8/P6k/8/8/8/8/8/4K3 w - - 0 1');
  await page.click(sq('a7'));
  await page.click(sq('a8'));
  assert.equal(await page.evaluate(`document.querySelectorAll('.promo button').length`), 4);
  await page.click('.promo button[aria-label="knight"]');
  assert.deepEqual(await moves(), ['a8=N']);
});

test('checkmate is reported and the engine is not started', { skip }, async () => {
  await setFen('6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1');
  await page.drag(sq('a1'), sq('a8'));
  await page.waitFor(`document.querySelector('#status').textContent === 'Checkmate · White wins'`);
  assert.equal(await text('#score'), '1–0');
  assert.equal(await page.evaluate(`document.querySelectorAll('#lines .pv').length`), 0);
  assert.equal(await page.evaluate(`document.querySelector('#engine-toggle').disabled`), true);
});

test('invalid FEN keeps the dialog open', { skip }, async () => {
  await setFen('not a fen');
  assert.match(await text('.dialog .error'), /^That FEN isn't valid: /);
  await page.key('Escape');
});

test('settings apply to the engine', { skip }, async () => {
  await setFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  await page.click('#settings');
  await page.evaluate(`(() => { const i = document.querySelector('#set-hash'); i.value = '32'; i.dispatchEvent(new Event('change')); })()`);
  await page.evaluate(`(() => { const s = document.querySelector('#set-stop'); s.value = 'depth'; s.dispatchEvent(new Event('change'));
    document.querySelector('#set-amount').value = '6'; })()`);
  await clickButton('Apply');
  await page.waitFor(`document.querySelector('#status').textContent === 'Done · depth 6'`);
  assert.match(await text('#engine-config'), /32 MB/);
});

test('review finds a blunder and saves annotations', { skip, timeout: 60000 }, async () => {
  await page.click('#open');
  await page.evaluate(`document.querySelector('.dialog textarea').value = '[White "A"]\\n[Black "B"]\\n\\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0'`);
  await clickButton('Load');
  await page.click('#tab-review');
  assert.equal(await text('#status'), 'Ready to review 8 positions.');
  await page.evaluate(`document.querySelector('#strength').value = '250000'`);
  await page.click('#review-run');
  await page.waitFor(`document.querySelector('#status').textContent.startsWith('Reviewed 8 of 8')`, 40000);
  await page.key('End');
  await page.key('p');
  assert.match(await text('#compare-title'), /Nf6 is a blunder/);
  assert.match(await text('#compare'), /Allows mate in 1/);
  assert.equal(await page.evaluate(`document.querySelectorAll('#board .badge').length`), 1);
  await page.screenshot(path.join(SHOTS, 'review.png'));
  // Setup folds away after a review; the review fits at 1024x768 without scrolling the page.
  assert.equal(await page.evaluate(`document.querySelector('#review-setup').hidden`), true);
  await page.setSize(1024, 768);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const fit = await page.evaluate(`(() => {
    const view = document.querySelector('#view-review').getBoundingClientRect();
    const status = document.querySelector('.statusline').getBoundingClientRect();
    return { page: document.documentElement.scrollHeight, overlap: view.bottom - status.top };
  })()`);
  assert.ok(fit.page <= 768, `page scrolls to ${fit.page}`);
  assert.ok(fit.overlap <= 0, `review overlaps the status line by ${fit.overlap}px`);
  await page.screenshot(path.join(SHOTS, 'review-1024.png'));
  await page.setSize(1440, 900);
  // Reviewing again with the same engine and budget gives the same numbers.
  const results = () =>
    page.evaluate(`[document.querySelector('#summary').textContent, document.querySelector('#graph path').getAttribute('d')]`);
  const first = await results();
  await page.click('#review-again');
  assert.equal(await page.evaluate(`document.querySelector('#review-setup').hidden`), false);
  await page.click('#review-run');
  await page.waitFor(`document.querySelector('#review-setup').hidden && document.querySelector('#status').textContent.startsWith('Reviewed 8 of 8')`, 40000);
  assert.deepEqual(await results(), first);
  await page.click('#tab-analyse');
});

test('game and position survive a reload', { skip }, async () => {
  await page.key('Home');
  await page.key('ArrowRight');
  await page.goto(url);
  await page.waitFor(`document.querySelector('#moves [aria-current="true"]')?.textContent === 'e4'`);
  assert.equal((await moves()).length, 7);
});

test('layout: no scroll on desktop, no horizontal overflow on a phone', { skip }, async () => {
  await page.click('#settings');
  await page.evaluate(`(() => { const s = document.querySelector('#set-stop'); s.value = 'never'; s.dispatchEvent(new Event('change')); })()`);
  await clickButton('Apply');
  await searching();
  for (const [width, height, name] of [[1440, 900, 'analyse'], [1280, 800, 'analyse-1280'], [390, 800, 'analyse-390']]) {
    await page.setSize(width, height);
    await new Promise((resolve) => setTimeout(resolve, 600));
    const size = await page.evaluate(`({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight })`);
    assert.ok(size.w <= width, `${width}px: horizontal overflow ${size.w}`);
    if (width > 820) assert.ok(size.h <= height, `${width}x${height}: page scrolls to ${size.h}`);
    await page.screenshot(path.join(SHOTS, `${name}.png`));
  }
});

test('a crashing engine is reported with its diagnostics and can be swapped out', { skip }, async () => {
  const choose = async (id) => {
    await page.click('#settings');
    await page.evaluate(`document.querySelector('#set-engine').value = '${id}'`);
    await clickButton('Apply');
  };
  await choose('crasher');
  await page.waitFor(`document.querySelector('#status').textContent === 'Engine stopped unexpectedly.'`);
  assert.equal(await page.evaluate(`document.querySelector('#restart').hidden`), false);
  assert.match(await text('#details pre'), /segmentation fault/);
  await choose('test-engine');
  await searching();
  assert.equal(await page.evaluate(`document.querySelector('#details').hidden`), true);
});

test('shortcut sheet lists keys as text', { skip }, async () => {
  await page.key('?');
  assert.doesNotMatch(await text('.dialog'), /object/);
  assert.equal(await page.evaluate(`document.querySelectorAll('.dialog kbd').length`), 11);
  await page.key('Escape');
});

const openText = async (pgn) => {
  await page.click('#open');
  await page.evaluate(`document.querySelector('.dialog textarea').value = ${JSON.stringify(pgn)}`);
  await clickButton('Load');
};

test('a file with several games offers a picker', { skip }, async () => {
  await openText('[White "First"]\n\n1. e4 *\n\n[White "Second"]\n\n1. d4 d5 *\n');
  assert.equal(await text('.dialog h2'), '2 games');
  await page.evaluate(`document.querySelectorAll('.dialog li button')[1].click()`);
  assert.deepEqual(await moves(), ['d4', 'd5']);
});

test('a broken PGN can be loaded up to the error', { skip }, async () => {
  await openText('1. e4 e5 2. Ke3 *');
  assert.match(await text('.dialog'), /Couldn't read this PGN at move 2 \(Ke3\)/);
  await clickButton('Load the moves up to there');
  assert.deepEqual(await moves(), ['e4', 'e5']);
});

test('saved PGN holds the game and its variations', { skip }, async () => {
  await openText('1. e4 e5 (1... c5) 2. Nf3 *');
  await page.evaluate(`(URL.createObjectURL = (blob) => { window.savedBlob = blob; return 'about:blank'; }, HTMLAnchorElement.prototype.click = () => {}, true)`);
  await page.click('#save');
  assert.match(await page.evaluate(`window.savedBlob.text()`), /1\. e4 e5 \(1\.\.\. c5\) 2\. Nf3 \*/);
});

test('replacing the game during a review ends the review', { skip, timeout: 30000 }, async () => {
  await page.click('#open');
  await page.evaluate(`document.querySelector('.dialog textarea').value = '1. d4 d5 2. c4 e6 3. Nc3 Nf6 *'`);
  await clickButton('Load');
  await page.click('#tab-review');
  await page.evaluate(`document.querySelector('#strength').value = '4000000'`);
  await page.click('#review-run');
  await page.waitFor(`document.querySelector('#status').textContent.startsWith('Reviewing')`);
  await page.click('#new');
  await page.waitFor(`document.querySelector('#status').textContent === 'Open a game, then start the review.'`);
  assert.equal(await text('#review-run'), 'Review game');
  await page.click('#tab-analyse');
});

test('damaged saved data is discarded, not fatal', { skip }, async () => {
  await page.evaluate(`localStorage.setItem('durga-studio', JSON.stringify({ pgn: '1. e4 *', ply: 5, engineOptions: 'x', stopMode: 7 }))`);
  await page.goto(url);
  await searching();
});

const moveCount = () => page.evaluate(`document.querySelectorAll('#play-moves button.mv').length`);
const yourMove = (count) => page.waitFor(
  `document.querySelector('#status').textContent.startsWith('Your move') && document.querySelectorAll('#play-moves button.mv').length === ${count}`);

test('play a game against the engine', { skip, timeout: 30000 }, async () => {
  await page.setSize(1440, 900);
  await page.click('#tab-play');
  await page.evaluate(`document.querySelector('#play-level').value = 'd4'`);
  await page.click('#play-start');
  await yourMove(0);
  await page.click(sq('e2'));
  await page.click(sq('e4'));
  await yourMove(2);
  assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('#evalbar')).visibility`), 'hidden');
  assert.equal(await page.evaluate(`document.querySelectorAll('#board .arrows path').length`), 0);
  // Own knight: e2, f3, h3. The engine's pieces cannot be moved.
  await page.click(sq('g1'));
  assert.equal(await page.evaluate(`document.querySelectorAll('#board .sq.target').length`), 3);
  await page.click(sq('e7'));
  assert.equal(await page.evaluate(`document.querySelectorAll('#board .sq.sel').length`), 0);
  await page.screenshot(path.join(SHOTS, 'play.png'));
  await page.click('#play-takeback');
  await yourMove(0);
  await page.click('#play-resign');
  await page.waitFor(`document.querySelector('#status').textContent === 'You resigned · the engine wins'`);
});

test('playing Black, the engine moves first', { skip, timeout: 30000 }, async () => {
  await page.evaluate(`document.querySelector('#play-side').value = 'b'`);
  await page.click('#play-start');
  await yourMove(1);
  await page.click(sq('e7'));
  await page.click(sq('e5'));
  await yourMove(3);
  await page.click('#tab-analyse');
  await searching();
});

test('a reply does not pull you away from an earlier move; End game keeps the moves', { skip, timeout: 30000 }, async () => {
  await page.click('#tab-play');
  await page.evaluate(`document.querySelector('#play-side').value = 'w'`);
  await page.evaluate(`document.querySelector('#play-level').value = 't1'`);
  await page.click('#play-start');
  await yourMove(0);
  await page.click(sq('e2'));
  await page.click(sq('e4'));
  await page.key('Home');
  await page.waitFor(`document.querySelectorAll('#play-moves button.mv').length === 2`);
  assert.match(await text('#status'), /^Earlier position/);
  assert.equal(await page.evaluate(`Boolean(document.querySelector('${sq('e2')} img'))`), true);
  await page.key('End');
  await yourMove(2);
  await page.click('#play-end');
  await searching();
  assert.equal(await page.evaluate(`document.querySelectorAll('#moves button.mv').length`), 2);
});

test('Settings cannot add lines to the engine you are playing', { skip, timeout: 30000 }, async () => {
  await page.click('#tab-play');
  await page.evaluate(`document.querySelector('#play-level').value = 'd4'`);
  await page.click('#play-start');
  await yourMove(0);
  await page.evaluate(`(() => { window.__sent = []; const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (m) { window.__sent.push(JSON.parse(m)); return send.call(this, m); }; })()`);
  await page.click('#settings');
  await page.evaluate(`(() => { const s = document.querySelector('#set-multipv'); s.value = '3'; s.dispatchEvent(new Event('change')); })()`);
  await clickButton('Apply');
  await page.click(sq('e2'));
  await page.click(sq('e4'));
  await yourMove(2);
  // What the engine holds when it starts to think: the last MultiPV sent before "analyse".
  const multipv = await page.evaluate(`window.__sent.slice(0, window.__sent.findLastIndex((m) => m.type === 'analyse'))
    .findLast((m) => m.type === 'options' && 'MultiPV' in m.options).options.MultiPV`);
  assert.equal(Number(multipv), 1);
  // Analysis gets the chosen number of lines back.
  await page.click('#play-end');
  await page.waitFor(`document.querySelectorAll('#lines .pv').length === 3`);
});

test('no errors in the browser console', { skip }, () => {
  assert.deepEqual(page.errors, []);
});
