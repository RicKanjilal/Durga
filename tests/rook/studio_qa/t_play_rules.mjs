// run3 Play mode rules: illegal input, promotion, every game end (by user and by engine), no go after the end.
import { startServer, sleep, procCount, E, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
import { savePgn } from './lib/review_ui.mjs';
import { playHelpers, rec, summary, engineLog, sent, shotPath, mainUci, positionAfter } from './lib/play.mjs';
import { writeFileSync } from 'node:fs';
const part = process.argv[2] ?? 'a';
const names = ['ok', 'script-mate', 'script-stale', 'script-rep', 'script-rep2', 'script-insuf'];
const server = await startServer({ port: 8472, engines: names.map((n) => [n, E(n)]) });
const ui = await openUi(server.url, { port: 9472 });
const { page } = ui;
const P = playHelpers(ui);
const goCount = (name, from) => sent(engineLog(name), from).filter((l) => l.startsWith('go')).map((l) => l);
async function ending({ label, engine, fen, side, userMoves, expect, result, engineGoes, level = 'd1' }) {
  if (fen) await ui.loadFen(fen);
  const L0 = engineLog(engine).length;
  await P.start({ side, level, fromHere: !!fen, opponent: engine });
  let n = side === 'b' && /^\S+ w /.test(fen ?? 'x w ') ? 1 : 0;
  if (n) await P.waitPly(1, 5000);
  for (const u of userMoves) {
    const ok = await P.move(u);
    if (!ok) { rec(`${label}: user move ${u} accepted`, false); break; }
    n = await P.plyCount();
    await P.waitFor(`(JSON.parse(localStorage.getItem('durga-studio')).ply||[]).length>${n} || /·/.test(document.querySelector('#status').textContent) && !/Your move/.test(document.querySelector('#status').textContent)`, 4000);
    await ui.wait(150);
  }
  await ui.wait(1200);
  const s = await P.snap();
  const g = mainUci(s.pgn);
  const goes = goCount(engine, L0);
  const pos = positionAfter(s.pgn);
  const someLegal = pos.legalMoves()[0];
  let locked = true;
  if (someLegal) { locked = !(await P.move(pos.uci(someLegal))); }
  rec(`${label}`, expect.test(s.status) && g.headers.Result === result && goes.length === engineGoes && locked,
    `status="${s.status}" Result=${g.headers.Result} engineGo=${goes.length}/${engineGoes} boardLocked=${locked} moves=${g.moves.join(' ')}`);
  await page.shot(shotPath(`play-end-${label.replace(/\W+/g, '-')}`));
  return s;
}
try {
  await P.waitFor(`/Analysing|Ready|move/.test(document.querySelector('#status').textContent)`, 15000);
  if (part === 'a') {
    // illegal input (ok engine, 3 s per move so there is time to try moving on its turn)
    await P.start({ side: 'w', level: 't3', opponent: 'ok' });
    await P.waitStatus(/Your move/, 5000);
    rec('illegal drag e2e5 rejected', !(await P.move('e2e5')));
    rec("moving the engine's piece (e7e5) rejected", !(await P.move('e7e5')));
    rec("clicking engine's knight then target rejected", !(await (async () => { await page.click(P && '#board [data-sq="62"]'); await page.click('#board [data-sq="45"]'); await ui.wait(150); return (await P.plyCount()) > 0; })()));
    rec('legal e2e4 accepted', await P.move('e2e4'));
    await ui.wait(300);
    const s1 = await P.snap();
    rec('status while engine thinks', /thinking/.test(s1.status), s1.status);
    rec('user move on engine turn (d2d4) rejected', !(await P.move('d2d4')));
    rec("user moving engine's piece on its turn (e7e5) rejected", !(await P.move('e7e5')));
    await P.waitPly(2, 5000);
    // promotion picker
    await ui.loadFen('8/P6k/8/8/8/8/8/K7 w - - 0 1');
    await P.start({ side: 'w', level: 'd1', fromHere: true, opponent: 'ok' });
    await page.drag('#board [data-sq="48"]', '#board [data-sq="56"]'); await ui.wait(200);
    const picker = await page.eval(`[...document.querySelectorAll('.promo button')].map(b=>b.getAttribute('aria-label')).join(',')`);
    await page.shot(shotPath('play-promo-picker'));
    if (picker) await page.click('.promo button[aria-label="knight"]');
    await P.waitPly(2, 4000);
    const gp = mainUci((await P.snap()).pgn);
    rec('promotion picker for the user, underpromotion to knight', picker === 'queen,rook,bishop,knight' && gp.moves[0] === 'a7a8n', `picker=${picker} moves=${gp.moves.join(' ')}`);
    // engine side promotion: FEN with engine pawn on 2nd rank (black), ok engine picks some move; check it is legal and game continues
  }
  if (part === 'b') {
    await ending({ label: 'user mates (Ra8#)', engine: 'ok', fen: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', side: 'w', userMoves: ['a1a8'], expect: /Checkmate · you win/, result: '1-0', engineGoes: 0 });
    // take back after the end reopens the game
    await page.click('#play-takeback'); await ui.wait(400);
    const tb = await P.snap();
    rec('take back after checkmate reopens the game', /Your move/.test(tb.status) && mainUci(tb.pgn).moves.length === 0 && mainUci(tb.pgn).headers.Result === '*', `status="${tb.status}" moves=${mainUci(tb.pgn).moves} Result=${mainUci(tb.pgn).headers.Result}`);
    await ending({ label: 'engine mates (as Black)', engine: 'script-mate', fen: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', side: 'b', userMoves: [], expect: /Checkmate · the engine wins/, result: '1-0', engineGoes: 1 });
    await ending({ label: 'user stalemates', engine: 'ok', fen: '7k/8/6Q1/8/8/8/8/K7 w - - 0 1', side: 'w', userMoves: ['a1a2'], expect: /Stalemate · draw/, result: '1/2-1/2', engineGoes: 0 });
    await ending({ label: 'engine stalemates', engine: 'script-stale', fen: '7k/8/6Q1/8/8/8/8/K7 w - - 0 1', side: 'b', userMoves: [], expect: /Stalemate · draw/, result: '1/2-1/2', engineGoes: 1 });
    await ending({ label: 'user captures to K v K', engine: 'ok', fen: '8/8/8/3k4/8/8/2r5/1K6 w - - 0 1', side: 'w', userMoves: ['b1c2'], expect: /Insufficient material · draw/, result: '1/2-1/2', engineGoes: 0 });
    await ending({ label: 'engine captures to K v K', engine: 'script-insuf', fen: '8/8/8/3k4/8/8/2r5/1K6 w - - 0 1', side: 'b', userMoves: [], expect: /Insufficient material · draw/, result: '1/2-1/2', engineGoes: 1 });
  }
  if (part === 'c') {
    await ending({ label: 'user 100th halfmove', engine: 'ok', fen: '8/8/8/4k3/8/8/8/R3K3 w - - 99 60', side: 'w', userMoves: ['a1a2'], expect: /Fifty-move rule · draw/, result: '1/2-1/2', engineGoes: 0 });
    await ending({ label: 'engine 100th halfmove', engine: 'ok', fen: '8/8/8/4k3/8/8/8/R3K3 w - - 98 60', side: 'w', userMoves: ['a1a2'], expect: /Fifty-move rule · draw/, result: '1/2-1/2', engineGoes: 1 });
    await page.click('#new'); await ui.wait(300);
    const L0 = engineLog('script-rep').length;
    await ending({ label: 'engine completes threefold', engine: 'script-rep', fen: null, side: 'w', userMoves: ['g1f3', 'f3g1', 'g1f3', 'f3g1'], expect: /Threefold repetition · draw/, result: '1/2-1/2', engineGoes: 4 });
    const lastPos = sent(engineLog('script-rep'), L0).filter((l) => l.startsWith('position')).at(-1);
    rec('engine sees the repetition history (full move list)', /moves g1f3 g8f6 f3g1 g8f6|moves g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1$/.test(lastPos ?? ''), lastPos);
    await page.click('#new'); await ui.wait(300);
    await ending({ label: 'user completes threefold', engine: 'script-rep2', fen: null, side: 'b', userMoves: ['g8f6', 'f6g8', 'g8f6', 'f6g8'], expect: /Threefold repetition · draw/, result: '1/2-1/2', engineGoes: 4 });
    const saved = await savePgn(ui);
    writeFileSync(`${QA}/logs/${process.env.QA_RUN}/play-threefold.pgn`, saved.text ?? '');
  }
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
console.log('console errors', JSON.stringify(page.errors));
rec('no console errors', page.errors.length === 0);
await page.close(); await server.stop(); await sleep(800);
console.log('left', procCount('hostile.mjs'), procCount('remote-debugging-port 9472'));
const viol = names.flatMap((n) => engineLog(n).filter((l) => /VIOLATION|BADMOVE|SCRIPT/.test(l.raw)).map((l) => `${n}: ${l.raw}`));
rec('fake engines saw no protocol violations / bad moves', viol.length === 0, viol.slice(0, 5).join(' || '));
summary();
