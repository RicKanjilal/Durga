// Review flow with the deterministic hostile engine; dumps logs/review_ok.json for verify_review.py
import { startServer, sleep, E, readLog, clearLog, procCount, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
import { runReview, savePgn, HARVEST } from './lib/review_ui.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
const server = await startServer({ port: 8473, engines: [['ok', E('ok')]] });
const ui = await openUi(server.url);
const { page } = ui;
const out = {};
const pgn = (n) => readFileSync(`${QA}/pgn/${n}.pgn`, 'utf8');
const rec = (n, ok, d = '') => console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} ${n} ${d}`);
try {
  await ui.wait(1500);
  const part = process.argv[2] ?? 'A';
  if (part === 'A') for (const name of ['morphy', 'blunder', 'fen-black', 'stalemate']) {
    clearLog('ok');
    await ui.loadPgn(pgn(name));
    const r = await runReview(ui, { strength: '250000' });
    r.saved = await savePgn(ui);
    r.log = readLog('ok');
    out[name] = r;
    rec(`review ${name}`, r.moves.length > 0, `${r.ms}ms status="${r.status}" glyphs=${r.moves.filter((m) => m.glyph).length} file=${r.saved.name}`);
    await page.shot(`${QA}/shots/${process.env.QA_RUN ?? 'run2'}/review-${name}.png`);
    if (name === 'morphy') {
      // N / P walk
      await page.press('Home'); await ui.wait(200);
      const walk = [];
      for (let i = 0; i < 40; i++) {
        await page.press('n'); await ui.wait(120);
        const s = await page.eval(`({cur: document.querySelector('#review-moves [aria-current=true]')?.textContent, title: document.querySelector('#compare-title').textContent, badge: document.querySelector('#board .badge')?.textContent ?? null, arrows: document.querySelectorAll('#board svg.arrows path').length})`);
        if (walk.length && walk.at(-1).cur === s.cur) break;
        walk.push(s);
      }
      out.walkN = walk;
      const back = [];
      for (let i = 0; i < 40; i++) {
        await page.press('p'); await ui.wait(120);
        const s = await page.eval(`document.querySelector('#review-moves [aria-current=true]')?.textContent ?? 'root'`);
        if (back.at(-1) === s) break;
        back.push(s);
      }
      out.walkP = back;
      rec('N walks critical moments, P walks back', null, `N: ${walk.map((w) => `${w.cur}[${w.badge}|arrows ${w.arrows}]`).join(' ')} || P: ${back.join(' ')}`);
      await page.shot(`${QA}/shots/${process.env.QA_RUN ?? 'run2'}/review-critical.png`);
      // eval bar in review view at final mate position
      await page.press('End'); await ui.wait(200);
      out.endState = await ui.state();
    }
  }
  // ---- interruption scenarios on the long game
  if (part === 'B') {
  clearLog('ok');
  await ui.loadPgn(pgn('random-long'));
  await page.click('#tab-review'); await ui.wait(200);
  if (await page.eval(`!document.querySelector('#review-again').hidden`)) await page.click('#review-again');
  await ui.setValue('#strength', '250000');
  await page.click('#review-run'); await ui.wait(3000);
  // navigate during review
  for (let i = 0; i < 10; i++) await page.press('ArrowRight');
  await ui.wait(200);
  let s = await page.eval(HARVEST);
  rec('navigate during review: review continues', s.runText === 'Cancel', s.status);
  await page.click('#review-run'); await ui.wait(800);   // Cancel
  s = await page.eval(HARVEST);
  const lg = readLog('ok');
  const searching = lg.lastIndexOf('> go') > lg.lastIndexOf('< bestmove');
  rec('cancel keeps partial results, engine idle, no live analysis in review tab', s.runText === 'Review game' && s.moves.some(() => true) && !searching, `status="${s.status}" blank=${JSON.stringify(s.blank)} engineSearching=${searching}`);
  await page.shot(`${QA}/shots/${process.env.QA_RUN ?? 'run2'}/review-cancelled.png`);
  out.partialSave = await savePgn(ui);
  // review again then load another game mid-review
  await page.click('#review-again'); await ui.wait(100);
  await page.click('#review-run'); await ui.wait(2000);
  clearLog('ok');
  await ui.loadPgn(pgn('blunder'));
  await ui.wait(1500);
  s = await page.eval(HARVEST);
  const lg2 = readLog('ok');
  rec('load another game mid-review: review stops, new game shown', s.runText === 'Review game', `status="${s.status}" moves=${s.moves.length} engine cmds after load: ${lg2.split('\n').filter((l) => / > /.test(l)).map((l) => l.split(' > ')[1]).slice(0, 8).join(' ; ')}`);
  // switch to Analyse tab mid-review
  await page.click('#review-run'); await ui.wait(1200);
  await page.click('#tab-analyse'); await ui.wait(1000);
  const a = await ui.state();
  rec('switch to Analyse tab during review', null, `status="${a.status}" score=${a.score} lines=${JSON.stringify(a.lines)} toggle=${a.toggle}`);
  await page.click('#tab-review'); await ui.wait(4000);
  s = await page.eval(HARVEST);
  rec('...back to Review tab', null, `run=${s.runText} status=${s.status}`);
  out.violations = (readLog('ok').match(/VIOLATION/g) ?? []).length;
  rec('no contract violations during review flows', out.violations === 0, String(out.violations));
  }
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
out.errors = page.errors;
writeFileSync(`${QA}/logs/${process.env.QA_RUN ?? 'run2'}/review_ok_${process.argv[2] ?? 'A'}.json`, JSON.stringify(out, null, 1));
console.log('console errors', JSON.stringify(page.errors));
await page.close(); await server.stop(); await sleep(800);
console.log('left', procCount('hostile.mjs'), procCount('remote-debugging-port 9471'));
