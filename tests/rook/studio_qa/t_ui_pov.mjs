// POV/sign, terminal positions, Space spam, engine switching/crash/hang UI flows, with hostile engines.
import { startServer, sleep, E, readLog, clearLog, procCount, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
const MODES = ['ok', 'mate-stm', 'mated-stm', 'crashmid', 'nobestmove', 'nouciok', 'flood', 'hugecp', 'multipv-ooo', 'illegalpv'];
for (const m of MODES) clearLog(m);
const server = await startServer({ port: 8473, engines: MODES.map((m) => [m, E(m)]) });
const ui = await openUi(server.url);
const { page } = ui;
const rec = (n, ok, d = '') => console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} ${n} ${d}`);
const shot = (n) => page.shot(`${QA}/shots/${process.env.QA_RUN ?? 'run2'}/${n}.png`);
async function useEngine(id) {
  await page.click('#settings'); await ui.wait(200);
  await page.eval(`(()=>{const s=document.querySelector('#set-engine');s.value=${JSON.stringify(id)};return 1})()`);
  await ui.byText('.dialog', 'Apply'); await ui.wait(900); await page.eval('(document.activeElement.blur(),1)');
}
try {
  await ui.wait(1500);
  // ---- POV with ok engine
  for (const [fen, want, label] of [
    ['4k3/8/8/8/8/8/4P3/4K3 b - - 0 1', '−0.07', 'black to move'],
    ['4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', '+0.07', 'white to move'],
  ]) {
    await ui.loadFen(fen); await ui.wait(700);
    const s = await ui.state();
    rec(`ok engine ${label}: score ${want}`, s.score === want && s.lines[0]?.startsWith(want) && s.barBlack === want.startsWith('−'), JSON.stringify({ score: s.score, line: s.lines[0], bar: s.bar, black: s.barBlack, h: s.barH }));
  }
  await page.press('f'); await ui.wait(300);
  let s = await ui.state();
  rec('flipped board keeps White POV score', s.score === '+0.07', s.score);
  await shot('pov-flipped'); await page.press('f');
  // ---- terminal positions (engine must not be asked)
  for (const [fen, status, score, label] of [
    ['rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3', 'Checkmate · Black wins', '0–1', 'checkmate (white mated)'],
    ['6k1/5ppp/8/8/8/8/8/R3K3 b - - 0 1', null, null, 'not mate'],
    ['R5k1/5ppp/8/8/8/8/8/4K3 b - - 0 1', 'Checkmate · White wins', '1–0', 'checkmate (black mated)'],
    ['k7/8/1Q6/8/8/8/8/7K b - - 0 1', 'Stalemate · draw', '0.00', 'stalemate'],
    ['k7/8/8/8/8/8/8/6NK w - - 0 1', 'Insufficient material · draw', null, 'insufficient material'],
  ]) {
    clearLog('ok');
    await ui.loadFen(fen); await ui.wait(800);
    s = await ui.state();
    const gos = (readLog('ok').match(/> go/g) ?? []).length;
    if (!status) continue;
    rec(`${label}: status/score, engine not started`, s.status === status && (!score || s.score === score) && gos === 0 && s.toggleDisabled,
      JSON.stringify({ status: s.status, score: s.score, bar: s.bar, barH: s.barH, lines: s.lines.length, gos, toggleDisabled: s.toggleDisabled }));
    await shot(`terminal-${label.split(' ')[0]}`);
  }
  // ---- Space spam 50x
  await ui.loadFen('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3'); await ui.wait(600);
  await page.press('Space'); await ui.wait(300);
  const probe = await ui.state();
  rec('Space right after loading a FEN via the dialog', null, `focused=${await page.eval('document.activeElement?.id||document.activeElement?.tagName')} dialog after Space=${probe.dialog}`);
  await shot('space-after-fen-dialog');
  await page.press('Escape'); await ui.wait(200);
  await page.eval('(document.activeElement.blur(),1)');
  clearLog('ok');
  for (let i = 0; i < 50; i++) await page.press('Space');
  await ui.wait(1500);
  s = await ui.state();
  const log = readLog('ok');
  const lastGo = log.lastIndexOf('> go'), lastBest = log.lastIndexOf('< bestmove');
  const engineSearching = lastGo > lastBest;
  rec('Space x50: UI state agrees with engine state', (s.toggle === 'Stop') === engineSearching && !log.includes('VIOLATION') && procCount('hostile.mjs ok') === 1,
    `ui toggle=${s.toggle} status="${s.status}" engineSearching=${engineSearching} procs=${procCount('hostile.mjs ok')} violations=${(log.match(/VIOLATION/g) ?? []).length} go=${(log.match(/> go/g) ?? []).length} stop=${(log.match(/> stop/g) ?? []).length}`);
  for (let i = 0; i < 51; i++) await page.press('Space');
  await ui.wait(1500);
  s = await ui.state();
  const log2 = readLog('ok');
  rec('Space x51 (odd): ends paused, engine idle', s.toggle === 'Resume' && log2.lastIndexOf('> go') < log2.lastIndexOf('< bestmove'), `toggle=${s.toggle} status=${s.status}`);
  await page.press('Space'); await ui.wait(800);
  // ---- MultiPV change while running
  clearLog('ok');
  await page.click('#settings'); await ui.wait(200);
  await page.eval(`(()=>{const i=document.querySelector('#set-multipv');i.value='5';i.dispatchEvent(new Event('change'));const t=document.querySelector('#set-threads');t.value='2';t.dispatchEvent(new Event('change'));const hh=document.querySelector('#set-hash');hh.value='64';hh.dispatchEvent(new Event('change'));return 1})()`);
  await ui.byText('.dialog', 'Apply'); await ui.wait(1000); await page.eval('(document.activeElement.blur(),1)');
  s = await ui.state();
  const l3 = readLog('ok');
  rec('MultiPV 5 / Threads / Hash while running: setoption only while idle, 5 lines shown', !l3.includes('VIOLATION') && s.lines.filter((l) => !l.startsWith('–')).length === 5,
    `lines=${s.lines.length} header=${await page.eval('document.querySelector("#engine-config").textContent')} sent: ${l3.split('\n').filter((l) => / > (setoption|stop|isready)/.test(l)).map((l) => l.split(' > ')[1]).join(' ; ')}`);
  // ---- mate scores
  await useEngine('mate-stm');
  for (const [fen, want] of [['4k3/8/8/8/8/8/4P3/4K3 b - - 0 1', '#−3'], ['4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', '#3']]) {
    await ui.loadFen(fen); await ui.wait(700); s = await ui.state();
    rec(`mate-stm engine: ${fen.split(' ')[1]} to move shows ${want}`, s.score === want && s.bar === '#3' && s.barBlack === want.includes('−'), JSON.stringify({ score: s.score, bar: s.bar, black: s.barBlack, h: s.barH, line: s.lines[0] }));
  }
  await useEngine('mated-stm');
  for (const [fen, want] of [['4k3/8/8/8/8/8/4P3/4K3 b - - 0 1', '#2'], ['4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', '#−2']]) {
    await ui.loadFen(fen); await ui.wait(700); s = await ui.state();
    rec(`mated-stm engine: ${fen.split(' ')[1]} to move shows ${want}`, s.score === want && s.barBlack === want.includes('−'), JSON.stringify({ score: s.score, bar: s.bar, black: s.barBlack, h: s.barH }));
  }
  rec('engine switch left one process', procCount('hostile.mjs mate-stm') === 0 && procCount('hostile.mjs ok') === 0 && procCount('hostile.mjs mated-stm') === 1, `${procCount('hostile.mjs')}`);
  await useEngine('hugecp'); await ui.wait(800); s = await ui.state();
  rec('huge cp (±2e9) displayed sanely', null, JSON.stringify({ score: s.score, bar: s.bar, h: s.barH, line: s.lines[0] }));
  await useEngine('multipv-ooo'); await ui.wait(800); s = await ui.state();
  rec('multipv lines out of order displayed in multipv order', null, JSON.stringify(s.lines));
  await useEngine('illegalpv'); await ui.wait(800); s = await ui.state();
  const arrows = await page.eval('document.querySelectorAll("#board svg.arrows path").length');
  rec('illegal PV: no arrows, score still shown', null, JSON.stringify({ score: s.score, lines: s.lines, arrows }));
  // ---- crash mid-search + restart
  await useEngine('crashmid'); await ui.wait(1200); s = await ui.state();
  rec('crash shows "Engine stopped unexpectedly." + Restart + Details', s.status === 'Engine stopped unexpectedly.' && s.restart && /segfault/.test(s.details), JSON.stringify({ status: s.status, restart: s.restart, details: s.details }));
  await shot('crash');
  await page.click('#restart'); await ui.wait(250); s = await ui.state();
  rec('restart after crash brings engine back (then it crashes again)', null, JSON.stringify({ status: s.status, procs: procCount('hostile.mjs crashmid') }));
  await ui.wait(1200);
  // ---- deaf engine: stop -> killed after 5 s
  await useEngine('nobestmove'); await ui.wait(600);
  const before = await ui.state(); rec('deaf engine analysing before stop', null, before.status);
  await page.press('Space'); const t0 = Date.now();
  let st;
  for (let i = 0; i < 20; i++) { await ui.wait(500); st = await ui.state(); if (st.restart) break; }
  const during = await page.eval('1'); 
  rec('no bestmove after stop -> "The engine stopped responding and was closed."', st.status === 'The engine stopped responding and was closed.' && procCount('hostile.mjs nobestmove') === 0, `${st.status} after ~${Date.now() - t0}ms procs=${procCount('hostile.mjs nobestmove')}`);
  // what did the UI show during those 5 s?
  // ---- no uciok
  await useEngine('nouciok');
  for (let i = 0; i < 14; i++) { await ui.wait(500); st = await ui.state(); if (st.restart) break; }
  rec('no uciok -> "The engine did not respond at start-up." with Restart', st.status === 'The engine did not respond at start-up.' && st.restart, JSON.stringify({ status: st.status, restart: st.restart, details: st.details }));
  await shot('nouciok');
  // ---- flood engine: UI responsiveness
  await useEngine('flood'); await ui.wait(2000);
  const t1 = Date.now(); await page.press('Space'); await ui.wait(50); const lag = Date.now() - t1;
  await ui.wait(800); s = await ui.state();
  rec('flood engine (~6-7k info/s): UI responsive, stop works', s.toggle === 'Resume', `key+eval roundtrip ${lag}ms, toggle=${s.toggle}`);
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
console.log('console errors', JSON.stringify(page.errors));
await page.close(); await server.stop(); await sleep(800);
console.log('left', procCount('hostile.mjs'), procCount('remote-debugging-port 9471'));
