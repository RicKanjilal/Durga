// run3 Play mode with failing engines: crash on its move, never answers, illegal bestmove; restart; PGN validity.
import { startServer, sleep, procCount, E, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
import { savePgn } from './lib/review_ui.mjs';
import { playHelpers, rec, summary, engineLog, sent, shotPath, mainUci, engineProcs } from './lib/play.mjs';
import { writeFileSync } from 'node:fs';
const part = process.argv[2] ?? 'a';
const names = ['ok', 'crashplay', 'hangplay', 'illegalbest'];
const server = await startServer({ port: 8472, engines: names.map((n) => [n, E(n)]) });
const ui = await openUi(server.url, { port: 9472 });
const { page } = ui;
const P = playHelpers(ui);
const procs = () => engineProcs().length;
const st = async () => { const s = await P.snap(); return { ...s, g: mainUci(s.pgn) }; };
try {
  await P.waitFor(`/Analysing|Ready|move/.test(document.querySelector('#status').textContent)`, 15000);
  if (part === 'a') {
    // crash on the engine's 2nd game move
    await P.start({ side: 'w', level: 'd1', opponent: 'crashplay' });
    await P.move('e2e4'); await P.waitPly(2, 4000);
    await P.move('d2d4'); await ui.wait(1500);
    let s = await st();
    rec('crash during engine move: message + Restart, moves kept', /stopped unexpectedly/i.test(s.status) && s.restart && s.g.moves.length === 3, `status="${s.status}" restart=${s.restart} moves=${s.g.moves} details=${(await ui.state()).details.slice(0, 120).replace(/\n/g, ' / ')}`);
    await page.shot(shotPath('play-crash'));
    rec('crash: board locked meanwhile', !(await P.move('e7e5')) || false, `moves=${(await st()).g.moves}`);
    await page.click('#restart'); await ui.wait(2500);
    s = await st();
    rec('Restart: engine back, it plays the pending reply (new process crashes again on its 2nd search -> CRASH_AT counts per process)', null, `status="${s.status}" moves=${s.g.moves} procs=${procs()}`);
    // after restart the new process's first search succeeds
    console.log('procs after restart:\n' + (await import('./lib/harness.mjs')).procs('hostile.mjs').join('\n'));
    rec('restart resumes the game', s.g.moves.length === 4 && /Your move/.test(s.status), `moves=${s.g.moves}`);
    // illegal bestmove
    await P.start({ side: 'w', level: 'd1', opponent: 'illegalbest' });
    await P.move('e2e4'); await ui.wait(1500);
    s = await st();
    rec('illegal bestmove: error shown, not played', /illegal move/i.test(s.status) && s.g.moves.length === 1, `status="${s.status}" moves=${s.g.moves} restart=${s.restart}`);
    await page.shot(shotPath('play-illegalbest'));
    // hang with 1 s per move: server watchdog
    await P.start({ side: 'w', level: 't1', opponent: 'hangplay' });
    const t0 = Date.now();
    await P.move('e2e4');
    const w = await P.waitFor(`!/thinking/.test(document.querySelector('#status').textContent)`, 20000, 200);
    s = await st();
    rec('no bestmove (1 s/move): watchdog ends it with a message', w > 0 && /stopped responding/i.test(s.status) && s.restart && s.g.moves.length === 1, `after ${Date.now() - t0} ms status="${s.status}" moves=${s.g.moves} procs=${procs()}`);
    await page.shot(shotPath('play-hang-t1'));
  }
  if (part === 'c') {
    await P.start({ side: 'w', level: 'd1', opponent: 'hangplay' });
    await P.move('e2e4'); await ui.wait(8000);
    let s = await st();
    rec('no bestmove (depth 1), clean start: status after 8 s', null, `status="${s.status}" moves=${s.g.moves} procs=${JSON.stringify(engineProcs())}`);
    const t0 = Date.now();
    await page.click('#play-takeback'); await ui.wait(300);
    s = await st();
    rec('take back on hung engine: immediate', s.g.moves.length === 0, `status="${s.status}"`);
    const w = await P.waitFor(`/stopped responding/i.test(document.querySelector('#status').textContent)`, 12000, 200);
    s = await st();
    rec('...engine closed with a message ~5 s later', w > 0, `after ${Date.now() - t0} ms status="${s.status}" moves=[${s.g.moves}] procs=${procs()}`);
    await page.eval(`(()=>{const s=document.querySelector('#play-opponent');s.value='ok';s.dispatchEvent(new Event('change'));return 1})()`);
    await ui.wait(1500);
    await P.move('e2e4'); await P.waitPly(2, 4000);
    s = await st();
    rec('switch to a working engine after the hang: game continues, one process', s.g.moves.length === 2 && procs() === 1, `moves=${s.g.moves} procs=${JSON.stringify(engineProcs())} status="${s.status}"`);
  }
  if (part === 'b') {
    // hang with 1 s per move, clean start: server watchdog
    {
      await P.start({ side: 'w', level: 't1', opponent: 'hangplay' });
      const t0 = Date.now();
      await P.move('e2e4');
      const w = await P.waitFor(`/stopped responding/i.test(document.querySelector('#status').textContent)`, 20000, 200);
      const s = await st();
      rec('no bestmove (1 s/move), clean start: watchdog closes engine with a message', w > 0 && s.restart && s.g.moves.length === 1, `after ${Date.now() - t0} ms status="${s.status}" moves=${s.g.moves} procs=${procs()} goes=${sent(engineLog('hangplay')).filter((l) => l.startsWith('go')).join(',')}`);
      await page.shot(shotPath('play-hang-t1'));
      await page.click('#restart'); await ui.wait(2500);
      const s2 = await st();
      rec('Restart after hang', null, `status="${s2.status}" procs=${procs()}`);
    }
    // hang with depth limit: no watchdog expected; user takes back
    await P.start({ side: 'w', level: 'd1', opponent: 'hangplay' });
    await P.move('e2e4'); await ui.wait(8000);
    let s = await st();
    rec('no bestmove (depth 1): status after 8 s', null, `status="${s.status}" moves=${s.g.moves}`);
    const t0 = Date.now();
    await page.click('#play-takeback');
    const w = await P.waitFor(`/stopped responding/i.test(document.querySelector('#status').textContent)`, 12000, 200);
    s = await st();
    rec('take back on a hung engine: game usable, engine closed with message', s.g.moves.length === 0, `msg after ${w} ms status="${s.status}" moves=${s.g.moves} procs=${procs()} restart=${s.restart}`);
    // switch to a good engine and continue
    await page.eval(`(()=>{const s=document.querySelector('#play-opponent');s.value='ok';s.dispatchEvent(new Event('change'));return 1})()`);
    await ui.wait(1500);
    await P.move('e2e4'); await P.waitPly(2, 4000);
    s = await st();
    rec('switch to working engine after hang: game continues', s.g.moves.length === 2 && procs() === 1, `moves=${s.g.moves} procs=${procs()} status="${s.status}"`);
    // FEN-start game -> save PGN, check SetUp/FEN
    await ui.loadFen('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1');
    await P.start({ side: 'w', level: 'd1', fromHere: true, opponent: 'ok' });
    await P.move('a1a8'); await ui.wait(600);
    const saved = await savePgn(ui);
    writeFileSync(`${QA}/logs/${process.env.QA_RUN}/play-fen-mate.pgn`, saved.text ?? '');
    rec('saved FEN-start game', /\[FEN "6k1\/5ppp\/8\/8\/8\/8\/5PPP\/R5K1 w - - 0 1"\]/.test(saved.text) && /\[Result "1-0"\]/.test(saved.text), (saved.text ?? '').replace(/\n/g, ' '));
    // reload mid-game (INFO)
    await P.start({ side: 'w', level: 't3', opponent: 'ok' }); await P.move('e2e4'); await ui.wait(300);
    await page.goto(server.url); await ui.wait(2000);
    s = await st();
    rec('reload mid-game', null, `view=${s.view} status="${s.status}" moves=${s.g.moves} Result=${s.g.headers.Result}`);
    // MultiPV after settings Apply carries into the next Play game?
    await P.start({ side: 'w', level: 'd1', opponent: 'ok' }); await P.move('e2e4'); await P.waitPly(2, 3000);
    await page.click('#settings'); await ui.wait(300);
    await page.eval(`(()=>{const i=document.querySelector('#set-multipv');i.value='3';i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}));return 1})()`);
    await ui.byText('.dialog', 'Apply'); await ui.wait(500);
    const L = engineLog('ok').length;
    await page.click('#play-start'); await ui.wait(300); await P.move('d2d4'); await P.waitPly(2, 3000);
    let cur = null; const at = [];
    for (const l of sent(engineLog('ok'), L)) { const m = /MultiPV value (\d+)/.exec(l); if (m) cur = m[1]; if (l.startsWith('go')) at.push(cur); }
    rec('after Lines=3 applied, next Play game search MultiPV', at.every((v) => v === '1' || v === null), `MultiPV state at go (null = unchanged since Apply set 3) ${JSON.stringify(at)}`);
  }
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
console.log('console errors', JSON.stringify(page.errors));
rec('no console errors', page.errors.length === 0);
await page.close(); await server.stop(); await sleep(1500);
console.log('left', procCount('hostile.mjs'), procCount('remote-debugging-port 9472'));
summary();
