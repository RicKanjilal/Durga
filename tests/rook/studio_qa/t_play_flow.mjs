// run3 Play mode flow: browsing while the engine thinks, take back / resign / End game / New game / engine switch /
// PGN load mid-search, settings mid-game, spam. Fake engines 'ok' and 'ok2' (movetime honoured).
import { startServer, sleep, procCount, E, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
import { playHelpers, rec, summary, engineLog, sent, shotPath, mainUci, positionAfter } from './lib/play.mjs';
import { readFileSync } from 'node:fs';
const part = process.argv[2] ?? 'a';
const names = ['ok', 'ok2', 'script-mate'];
const server = await startServer({ port: 8472, engines: names.map((n) => [n, E(n)]) });
const ui = await openUi(server.url, { port: 9472 });
const { page } = ui;
const P = playHelpers(ui);
const procs = () => procCount('hostile.mjs');
const moves = async () => mainUci((await P.snap()).pgn).moves;
const pieceAt = (name) => page.eval(`document.querySelector(${JSON.stringify('#board [data-sq="' + ((name.charCodeAt(1) - 49) * 8 + (name.charCodeAt(0) - 97)) + '"]')}).getAttribute('aria-label')`);
const gos = (n, from) => sent(engineLog(n), from).filter((l) => l.startsWith('go'));
/** Searches overlapping or commands during search, from the engine's own log. */
const violations = () => names.flatMap((n) => engineLog(n).filter((l) => /VIOLATION|BADMOVE/.test(l.raw)).map((l) => `${n}: ${l.raw}`));
try {
  await P.waitFor(`/Analysing|Ready|move/.test(document.querySelector('#status').textContent)`, 15000);
  if (part === 'a') {
    // 1. browse back while the engine thinks (3 s)
    await P.start({ side: 'w', level: 't3', opponent: 'ok' });
    await P.move('e2e4'); await ui.wait(400);
    await page.click('#prev'); await ui.wait(200);
    let s = await P.snap();
    rec('browse back during thinking: status', /Earlier position/.test(s.status), `status="${s.status}" ply=${JSON.stringify(s.ply)}`);
    await P.waitFor(`(()=>{const p=JSON.parse(localStorage.getItem('durga-studio'));return /\\b1\\.\\.\\.|e4 \\S+/.test(p.pgn)&&p.pgn.split(/\\s+/).length>0})()`, 100);
    await ui.wait(3300);
    s = await P.snap();
    const m1 = mainUci(s.pgn).moves;
    rec('reply added to game while browsing, view not yanked', m1.length === 2 && m1[0] === 'e2e4' && s.ply.length === 0 && (await pieceAt('e2')) === 'e2, white pawn', `moves=${m1} viewPly=${JSON.stringify(s.ply)} e2="${await pieceAt('e2')}" status="${s.status}"`);
    await page.shot(shotPath('play-browse-earlier'));
    rec('input refused at the earlier position (d2d4)', !(await P.move('d2d4')) && (await moves()).length === 2);
    await page.click('#last'); await ui.wait(200);
    s = await P.snap();
    rec('back at the latest move: your move, board shows reply', /Your move/.test(s.status) && s.ply.length === 2, `status="${s.status}" ply=${s.ply}`);
    const pos = positionAfter(s.pgn);
    const legal = pos.legalMoves().map((m) => pos.uci(m)).filter((u) => u.length === 4);
    rec('user can move again at the latest position', await P.move(legal.includes('d2d4') ? 'd2d4' : legal[0]));
    // 2. back and forward again before the reply arrives
    await ui.wait(300); await page.click('#prev'); await ui.wait(150); await page.click('#first'); await ui.wait(150); await page.click('#last'); await ui.wait(150);
    await P.waitPly(4, 5000);
    s = await P.snap();
    rec('back+forward before reply: reply shown at the tip', s.ply.length === 4 && mainUci(s.pgn).moves.length === 4 && /Your move/.test(s.status), `ply=${s.ply.length} status="${s.status}"`);
    // 3. rapid browsing (40 clicks) during thinking
    const n0 = (await moves()).length;
    const pos2 = positionAfter(s.pgn);
    await P.move(pos2.uci(pos2.legalMoves().find((m) => !m.captured && !m.promotion)));
    for (let i = 0; i < 20; i++) { await page.press('ArrowLeft'); await page.press('ArrowRight'); }
    await ui.wait(3500);
    s = await P.snap();
    const m3 = mainUci(s.pgn).moves;
    rec('rapid browsing during thinking: exactly one reply, legal game', m3.length === n0 + 2 && s.ply.length === n0 + 2, `moves=${m3.length} (exp ${n0 + 2}) viewPly=${s.ply.length} status="${s.status}"`);
    // 4. engine's reply mates while the person browses an earlier move
    await ui.loadFen('6k1/1p3ppp/8/8/8/8/5PPP/R5K1 b - - 0 1');
    await P.start({ side: 'b', level: 't3', fromHere: true, opponent: 'script-mate' });
    await P.move('b7b6'); await ui.wait(400);
    await page.click('#prev'); await ui.wait(3500);
    s = await P.snap();
    rec('mating reply while browsing: game ends, view kept', /Checkmate · the engine wins/.test(s.status) && mainUci(s.pgn).headers.Result === '1-0' && s.ply.length === 0 && mainUci(s.pgn).moves.join(' ') === 'b7b6 a1a8', `status="${s.status}" Result=${mainUci(s.pgn).headers.Result} ply=${JSON.stringify(s.ply)} moves=${mainUci(s.pgn).moves}`);
    await page.click('#last'); await ui.wait(300);
    rec('...then at the tip the board stays locked', !(await P.move('g8f8')));
    await page.shot(shotPath('play-mate-while-browsing'));
  }
  if (part === 'b') {
    // take back after a reply
    await P.start({ side: 'w', level: 'd1', opponent: 'ok' });
    await P.move('e2e4'); await P.waitPly(2, 3000);
    await P.move('d2d4'); await P.waitPly(4, 3000);
    let L = engineLog('ok').length;
    await page.click('#play-takeback'); await ui.wait(800);
    let s = await P.snap();
    rec('take back removes user move + reply, no new search', mainUci(s.pgn).moves.length === 2 && /Your move/.test(s.status) && gos('ok', L).length === 0, `moves=${mainUci(s.pgn).moves} status="${s.status}" go=${gos('ok', L).length}`);
    // take back while thinking (3 s)
    await P.start({ side: 'w', level: 't3', opponent: 'ok' });
    L = engineLog('ok').length;
    await P.move('e2e4'); await ui.wait(600);
    await page.click('#play-takeback'); await ui.wait(3600);
    s = await P.snap();
    const tl = sent(engineLog('ok'), L);
    rec('take back while thinking: search stopped, bestmove discarded', mainUci(s.pgn).moves.length === 0 && tl.includes('stop') && gos('ok', L).length === 1 && /Your move/.test(s.status), `moves=[${mainUci(s.pgn).moves}] sent=${tl.join(' | ')} status="${s.status}"`);
    L = engineLog('ok').length;
    await P.move('d2d4'); await P.waitPly(2, 5000);
    const pc = sent(engineLog('ok'), L).filter((l) => l.startsWith('position')).at(-1);
    s = await P.snap();
    rec('next search is for the new position only', /moves d2d4$/.test(pc ?? '') && mainUci(s.pgn).moves[0] === 'd2d4', `${pc} moves=${mainUci(s.pgn).moves}`);
    // take back as Black when only the engine's first move exists
    await P.start({ side: 'b', level: 'd1', opponent: 'ok' }); await P.waitPly(1, 3000);
    s = await P.snap();
    const tbEnabled = !s.takeback.disabled;
    await page.click('#play-takeback'); await ui.wait(1000);
    s = await P.snap();
    rec('take back as Black before your first move', null, `button enabled=${tbEnabled}; after: moves=[${mainUci(s.pgn).moves}] status="${s.status}"`);
    // resign while thinking
    await P.start({ side: 'w', level: 't3', opponent: 'ok' });
    await P.move('e2e4'); await ui.wait(500);
    L = engineLog('ok').length;
    await page.click('#play-resign'); await ui.wait(3500);
    s = await P.snap();
    rec('resign while thinking: no stray reply, 0-1', mainUci(s.pgn).moves.length === 1 && mainUci(s.pgn).headers.Result === '0-1' && /resigned/.test(s.status) && sent(engineLog('ok'), L).includes('stop'), `moves=[${mainUci(s.pgn).moves}] Result=${mainUci(s.pgn).headers.Result} status="${s.status}"`);
    // End game while thinking
    await P.start({ side: 'w', level: 't3', opponent: 'ok' });
    await P.move('e2e4'); await ui.wait(500);
    L = engineLog('ok').length;
    await page.click('#play-end'); await ui.wait(3500);
    s = await P.snap();
    const after = sent(engineLog('ok'), L);
    rec('End game while thinking: analyse view, moves kept, no stray reply', s.view === 'view-analyse' && mainUci(s.pgn).moves.join(' ') === 'e2e4' && mainUci(s.pgn).headers.Result === '*', `view=${s.view} moves=[${mainUci(s.pgn).moves}] Result=${mainUci(s.pgn).headers.Result} status="${s.status}" sent=${after.slice(0, 8).join(' | ')}`);
    rec('after End game: analysis allowed, both colours movable', await P.move('e7e5'), `status="${(await P.snap()).status}"`);
    await page.shot(shotPath('play-end-game'));
    await P.tab(); await ui.wait(300);
    s = await P.snap();
    rec('Play tab after End game', null, `status="${s.status}" start="${s.start.text}" controlsHidden=${s.takeback.hidden} moves=${mainUci(s.pgn).moves}`);
    // End game after a finished game
    await P.start({ side: 'w', level: 'd1', opponent: 'ok' }); await P.move('e2e4'); await P.waitPly(2, 3000);
    await page.click('#play-resign'); await ui.wait(200); await page.click('#play-end'); await ui.wait(400);
    s = await P.snap();
    rec('End game after resign keeps result + moves', s.view === 'view-analyse' && mainUci(s.pgn).headers.Result === '0-1' && mainUci(s.pgn).moves.length === 2, `view=${s.view} Result=${mainUci(s.pgn).headers.Result}`);
  }
  if (part === 'c') {
    // New game while thinking
    await P.start({ side: 'w', level: 't3', opponent: 'ok' });
    await P.move('e2e4'); await ui.wait(500);
    let L = engineLog('ok').length;
    await page.click('#play-start'); await ui.wait(3500);
    let s = await P.snap();
    let t = sent(engineLog('ok'), L);
    rec('New game while thinking: fresh game, ucinewgame, no stray move', mainUci(s.pgn).moves.length === 0 && t.includes('ucinewgame') && /Your move/.test(s.status), `moves=[${mainUci(s.pgn).moves}] sent=${t.join(' | ')}`);
    // switch engine mid-game while thinking (ok -> ok2)
    await P.move('e2e4'); await P.waitPly(2, 5000);
    await P.move('d2d4'); await ui.wait(500);
    L = engineLog('ok2').length;
    await page.eval(`(()=>{const s=document.querySelector('#play-opponent');s.value='ok2';s.dispatchEvent(new Event('change'));return 1})()`);
    await ui.wait(4500);
    s = await P.snap();
    const g = mainUci(s.pgn);
    const pos2 = sent(engineLog('ok2'), L).filter((l) => l.startsWith('position')).at(-1);
    rec('switch engine while it thinks: new engine replies to the same position', g.moves.length === 4 && /moves e2e4 \S+ d2d4$/.test(pos2 ?? '') && /Your move/.test(s.status), `moves=${g.moves} ok2 position=${pos2} status="${s.status}"`);
    rec('switch engine: exactly one engine process', procs() === 1, `hostile procs=${procs()}`);
    rec('switch engine: opponent header updated', g.headers.Black === 'ok2', JSON.stringify(g.headers));
    const ok2sent = sent(engineLog('ok2'), L);
    rec('switch engine: MultiPV 1 on the new engine before its game search', (() => { let cur = null; for (const l of ok2sent) { const m = /MultiPV value (\d+)/.exec(l); if (m) cur = m[1]; if (l.startsWith('go')) return cur === '1'; } return false; })(), ok2sent.slice(0, 10).join(' | '));
    rec('switch engine: no go infinite on new engine', !ok2sent.some((l) => l.includes('infinite')));
    // switch engine while it's the user's turn, then continue
    await page.eval(`(()=>{const s=document.querySelector('#play-opponent');s.value='ok';s.dispatchEvent(new Event('change'));return 1})()`);
    await ui.wait(1500);
    const pos3 = positionAfter((await P.snap()).pgn);
    const L3 = engineLog('ok').length;
    await P.move(pos3.uci(pos3.legalMoves().find((m) => !m.captured && !m.promotion))); await P.waitPly(6, 5000);
    s = await P.snap();
    rec('switch on user turn then continue: ok replies', mainUci(s.pgn).moves.length === 6 && gos('ok', L3).length === 1, `moves=${mainUci(s.pgn).moves.length} procs=${procs()}`);
    // load a PGN while thinking
    await P.move(positionAfter(s.pgn).uci(positionAfter(s.pgn).legalMoves().find((m) => !m.captured && !m.promotion))); await ui.wait(500);
    await ui.loadPgn(readFileSync(`${QA}/pgn/morphy.pgn`, 'utf8')); await ui.wait(3500);
    s = await P.snap();
    const gm = mainUci(s.pgn);
    rec('load PGN while thinking: game replaced, no stray engine move', /Morphy/.test(gm.headers.White) && gm.moves.length === 33 && !/thinking/.test(s.status), `White=${gm.headers.White} moves=${gm.moves.length} status="${s.status}" view=${s.view}`);
    rec('board after PGN load in Play tab', null, `start="${s.start.text}" takebackHidden=${s.takeback.hidden} drag accepted=${await P.move('e2e4')}`);
    // settings: edit Lines (MultiPV) to 3 and apply mid-game
    await P.start({ side: 'w', level: 't1', opponent: 'ok' });
    await P.move('e2e4'); await ui.wait(300);
    L = engineLog('ok').length;
    await page.click('#settings'); await ui.wait(300);
    await page.eval(`(()=>{const i=document.querySelector('#set-multipv');i.value='3';i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}));return 1})()`);
    await ui.byText('.dialog', 'Apply'); await ui.wait(2500);
    s = await P.snap();
    t = sent(engineLog('ok'), L);
    let cur = null, mpvAtGo = [];
    for (const l of t) { const m = /MultiPV value (\d+)/.exec(l); if (m) cur = m[1]; if (l.startsWith('go')) mpvAtGo.push(cur); }
    rec('settings Apply mid-search: engine resumes and still plays the move', mainUci(s.pgn).moves.length === 2, `moves=${mainUci(s.pgn).moves} status="${s.status}"`);
    rec('settings Apply (Lines=3) mid-game: game search still MultiPV 1', mpvAtGo.length > 0 && mpvAtGo.every((v) => v === '1' || v === null), `MultiPV at each go=${JSON.stringify(mpvAtGo)} sent=${t.join(' | ')}`);
  }
  if (part === 'd') {
    // spam New game 20x (White, 1 s)
    await P.start({ side: 'w', level: 't1', opponent: 'ok' });
    await P.move('e2e4');
    for (let i = 0; i < 20; i++) await page.eval(`(document.querySelector('#play-start').click(),1)`);
    await ui.wait(2500);
    let s = await P.snap();
    rec('spam New game x20: clean new game', mainUci(s.pgn).moves.length === 0 && /Your move/.test(s.status) && procs() === 1, `moves=[${mainUci(s.pgn).moves}] status="${s.status}" procs=${procs()}`);
    // spam Take back 20x during thinking
    await P.move('e2e4'); await P.waitPly(2, 4000); await P.move('d2d4'); await ui.wait(200);
    for (let i = 0; i < 20; i++) await page.eval(`(document.querySelector('#play-takeback').click(),1)`);
    await ui.wait(2500);
    s = await P.snap();
    rec('spam Take back x20 while thinking: back to start, no stray move', mainUci(s.pgn).moves.length === 0 && /Your move/.test(s.status), `moves=[${mainUci(s.pgn).moves}] status="${s.status}"`);
    // as Black: alternate New game / Take back 20x fast, engine moves first each time
    await P.setup({ side: 'b', level: 'd1', opponent: 'ok' });
    for (let i = 0; i < 20; i++) {
      await page.eval(`(document.querySelector('#play-start').click(),1)`);
      await page.eval(`(document.querySelector('#play-takeback').click(),1)`);
      if (i % 5 === 0) await ui.wait(60);
    }
    await ui.wait(2500);
    s = await P.snap();
    const g = mainUci(s.pgn);
    rec('spam New/Take back as Black x20: one engine move, your turn', g.moves.length === 1 && /Your move/.test(s.status) && procs() === 1, `moves=[${g.moves}] status="${s.status}" procs=${procs()}`);
    // spam via keyboard browsing + takeback + new mixed, with 1 s engine
    await P.setup({ side: 'w', level: 't1', opponent: 'ok' });
    await page.click('#play-start'); await P.move('e2e4');
    for (let i = 0; i < 30; i++) {
      const b = ['#play-takeback', '#play-start', '#prev', '#next'][i % 4];
      await page.eval(`(document.querySelector('${b}').click(),1)`);
    }
    await ui.wait(2500);
    s = await P.snap();
    rec('mixed spam x30: consistent state', /Your move/.test(s.status) && mainUci(s.pgn).moves.length % 2 === 0, `moves=[${mainUci(s.pgn).moves}] status="${s.status}" procs=${procs()}`);
    // finally play on normally
    const pos = positionAfter(s.pgn);
    const n = mainUci(s.pgn).moves.length;
    await page.click('#last');
    await P.move(pos.uci(pos.legalMoves().find((m) => !m.captured && !m.promotion))); await P.waitPly(n + 2, 4000);
    rec('game continues normally after spam', (await moves()).length === n + 2);
  }
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
console.log('console errors', JSON.stringify(page.errors));
rec('no console errors', page.errors.length === 0);
const v = violations();
rec('fake engines: no position/go/setoption/ucinewgame during a search, no bad moves', v.length === 0, v.slice(0, 5).join(' || '));
await page.close(); await server.stop(); await sleep(1500);
console.log('left', procCount('hostile.mjs'), procCount('remote-debugging-port 9472'));
summary();
