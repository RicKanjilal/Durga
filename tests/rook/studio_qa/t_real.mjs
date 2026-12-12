// Real engine (frozen Durga rc2 via spy proxy): analysis spam, navigation, mate POV, review x2 (repeatability).
import { startServer, sleep, E, readLog, clearLog, procCount, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
import { runReview, savePgn } from './lib/review_ui.mjs';
import { checkSpy } from './lib/spycheck.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
const part = process.argv[2] ?? 'A';
const LABEL = process.argv[3] ?? 'durga';   // durga (rc2) | durgab4
clearLog(`spy-${LABEL}`);
const server = await startServer({ port: 8475, engines: [['DurgaSpy', E(`spy-${LABEL}`)]] });
const rec = (n, ok, d = '') => console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} ${n} ${d}`);
const spyChildren = () => {
  const rows = execSync('ps -ww -eo pid=,ppid=,args=').toString().split('\n').map((l) => l.trim().split(/\s+/)).filter((r) => r.length > 2);
  const spies = rows.filter((r) => r[2] === 'node' && r[3]?.endsWith('spy.mjs') && r[4] === LABEL).map((r) => r[0]);
  return `${spies.length} spy / ${rows.filter((r) => spies.includes(r[1])).length} engine`;
};
const ui = await openUi(`${server.url}nothing.html`);
const { page } = ui;
await page.eval(`(localStorage.setItem('durga-studio', JSON.stringify({engineOptions:{durgaspy:{Hash:16,Threads:1}}})),1)`);
await page.goto(server.url);
const out = {};
try {
  await ui.wait(2500);
  rec('engine header', null, await page.eval('document.querySelector("#engine-name").textContent + " | " + document.querySelector("#engine-config").textContent'));
  if (part === 'A') {
    for (const [fen, want] of [['3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1', '#−1'], ['6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', '#1'],
      ['6k1/5ppp/8/8/8/8/5PPP/3r2K1 w - - 0 1', null], ['6k1/5ppp/8/8/8/8/r4PPP/1r4K1 w - - 0 1', null]]) {
      await ui.loadFen(fen); await ui.wait(1500);
      const s = await ui.state();
      rec(`real engine mate POV ${fen.split(' ')[1]} to move`, want ? s.score === want : null, JSON.stringify({ score: s.score, bar: s.bar, black: s.barBlack, status: s.status, line: s.lines[0] }));
    }
    await ui.loadPgn(readFileSync(`${QA}/pgn/random-long.pgn`, 'utf8'));
    await page.eval('(document.activeElement.blur(),1)');
    await page.press('Home'); await ui.wait(500);
    for (let i = 0; i < 40; i++) await page.press('ArrowRight');
    await ui.wait(600);
    for (let i = 0; i < 50; i++) await page.press('Space');
    await ui.wait(800);
    for (let i = 0; i < 20; i++) { await page.press('ArrowLeft'); await ui.wait(i * 7); }
    await ui.wait(1000);
    const s = await ui.state();
    const chk = checkSpy(readLog(`spy-${LABEL}`));
    rec('real engine: rapid nav + Space x50: contract §6.1, stop latency, one process', chk.violations.length === 0 && spyChildren() === '1 spy / 1 engine',
      `${JSON.stringify(chk)} ui toggle=${s.toggle} status="${s.status}" engine procs under spy=${spyChildren()}`);
    rec('UI state matches engine state', (s.toggle === 'Stop') === chk.endsSearching, `ui=${s.toggle} engineSearching=${chk.endsSearching}`);
    await page.shot(`${QA}/shots/${process.env.QA_RUN ?? 'run2'}/real-analysis.png`);
  } else {
    for (const run of [1, 2]) {
      clearLog(`spy-${LABEL}`);
      await ui.loadPgn(readFileSync(`${QA}/pgn/blunder.pgn`, 'utf8'));
      const r = await runReview(ui, { strength: '250000', timeout: 200000 });
      r.saved = await savePgn(ui);
      r.log = readLog(`spy-${LABEL}`);
      out[`blunder${run}`] = r;
      const chk = checkSpy(r.log);
      const sent = r.log.split('\n').filter((l) => / > (setoption|go)/.test(l)).map((l) => l.split(' > ')[1]);
      rec(`real review run ${run}`, chk.violations.length === 0, `${r.ms}ms status="${r.status}" glyphs=${r.moves.map((m) => m.text).join(' ')} | ${[...new Set(sent)].join(' ; ')}`);
      await page.click('#tab-analyse'); await ui.wait(300);
    }
    const g = (r) => r.moves.map((m) => m.text).join(' ');
    rec('review repeatable with node budget (same verdicts twice)', g(out.blunder1) === g(out.blunder2), `${g(out.blunder1)} || ${g(out.blunder2)}`);
    await page.shot(`${QA}/shots/${process.env.QA_RUN ?? 'run2'}/real-review.png`);
    writeFileSync(`${QA}/logs/${process.env.QA_RUN ?? 'run2'}/review_real_${LABEL}.json`, JSON.stringify(out, null, 1));
  }
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
console.log('console errors', JSON.stringify(page.errors));
await page.close(); await server.stop(); await sleep(1500);
console.log('left spy', procCount(`spy.mjs ${LABEL} `), 'firefox', procCount('remote-debugging-port 9471'));
