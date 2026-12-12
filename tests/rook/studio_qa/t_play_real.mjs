// run3 Play mode with real Durga rc2 behind spy.mjs: side/orientation, latency, UCI contract, hidden help, PGN save.
import { startServer, sleep, procCount, QA, E } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
import { savePgn } from './lib/review_ui.mjs';
import { playHelpers, rec, summary, engineLog, sent, shotPath, mainUci, positionAfter, someMove } from './lib/play.mjs';
import { writeFileSync } from 'node:fs';
const part = process.argv[2] ?? 'a';
const server = await startServer({ port: 8472, engines: [['Durga rc2', E('spy-durga')]] });
const ui = await openUi(server.url, { port: 9472 });
const { page } = ui;
const P = playHelpers(ui);
const LOG = 'spy-durga';
const goLatencies = (from) => {
  const log = engineLog(LOG).slice(from);
  const out = [];
  for (let i = 0; i < log.length; i++) if (log[i].dir === '>' && log[i].text.startsWith('go ')) {
    const b = log.slice(i + 1).find((l) => l.dir === '<' && l.text.startsWith('bestmove'));
    out.push({ go: log[i].text, ms: b ? b.t - log[i].t : null, best: b?.text });
  }
  return out;
};
async function userMove(k = 0) {
  const s = await P.snap();
  const u = someMove(positionAfter(s.pgn), k);
  const t0 = Date.now();
  const ok = await P.move(u);
  return { u, ok, t0 };
}
try {
  await P.waitFor(`/Analysing|Ready|move/.test(document.querySelector('#status').textContent)`, 15000);
  if (part === 'a') {
    // 1. White, 1 s per move
    let L0 = engineLog(LOG).length;
    await P.start({ side: 'w', level: 't1' });
    let s = await P.snap();
    rec('White: board faces White (a8 top-left)', s.topLeft === 56, `topLeft=${s.topLeft} status="${s.status}"`);
    rec('hidden help at start', !s.evalbarVisible && s.arrows === 0 && s.linesVisible === 0 && s.scoreVisible === null, JSON.stringify({ e: s.evalbarVisible, a: s.arrows, l: s.linesVisible, sc: s.scoreVisible }));
    const ui_lat = [];
    for (let i = 0; i < 4; i++) {
      const n = await P.plyCount();
      const m = await userMove(i);
      if (!m.ok) { rec(`user move ${m.u} accepted`, false); break; }
      const w = await P.waitPly(n + 2, 8000);
      ui_lat.push(w);
      s = await P.snap();
      if (i === 1) {
        await page.shot(shotPath('play-real-white'));
        rec('hidden help mid-game', !s.evalbarVisible && s.arrows === 0 && s.linesVisible === 0, JSON.stringify({ e: s.evalbarVisible, a: s.arrows, l: s.linesVisible }));
      }
      if (/over|win|draw/.test(s.status)) break;
    }
    rec('UI reply latency (user move -> reply shown), ms', ui_lat.every((x) => x > 0 && x < 1700), JSON.stringify(ui_lat));
    const sentA = sent(engineLog(LOG), L0);
    const lat = goLatencies(L0);
    rec('engine go commands are movetime 1000', lat.length >= 4 && lat.every((l) => l.go === 'go movetime 1000'), JSON.stringify(lat));
    rec('go->bestmove within 1000+150 ms', lat.every((l) => l.ms !== null && l.ms <= 1150), lat.map((l) => l.ms).join(','));
    const firstGo = sentA.findIndex((l) => l.startsWith('go'));
    rec('ucinewgame before first game search', sentA.slice(0, firstGo).includes('ucinewgame'), sentA.slice(0, firstGo).join(' | '));
    const mpv = sentA.filter((l) => /setoption name MultiPV/.test(l));
    rec('MultiPV is 1 for game searches (last MultiPV before each go)', (() => { let cur = null; for (const l of sentA) { const m = /MultiPV value (\d+)/.exec(l); if (m) cur = m[1]; if (l.startsWith('go') && cur !== '1') return false; } return true; })(), JSON.stringify(mpv));
    rec('no go infinite while playing', !sentA.some((l) => l.includes('infinite')), '');
    const positions = sentA.filter((l) => l.startsWith('position'));
    const main = mainUci((await P.autosave()).pgn).moves;
    const lastPos = positions.at(-1);
    rec('position sends start FEN + full move list', lastPos?.startsWith('position fen rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1 moves ') && lastPos.endsWith(main.slice(0, -1).join(' ')), `${lastPos}  game=${main.join(' ')}`);
    // protocol: no position/go while a search runs
    let searching = false, viol = [];
    for (const l of engineLog(LOG).slice(L0)) {
      if (l.dir === '>' && l.text.startsWith('go')) { if (searching) viol.push(l.raw); searching = true; }
      else if (l.dir === '>' && /^(position|setoption|ucinewgame)/.test(l.text) && searching) viol.push(l.raw);
      else if (l.dir === '<' && l.text.startsWith('bestmove')) searching = false;
    }
    rec('never position/go/setoption during a search', viol.length === 0, viol.slice(0, 3).join(' || '));
    // resign + save
    await page.click('#play-resign'); await ui.wait(300);
    s = await P.snap();
    rec('resign: result shown', /resigned/.test(s.status), `status="${s.status}"`);
    const saved = await savePgn(ui);
    writeFileSync(`${QA}/logs/${process.env.QA_RUN}/play-real-white.pgn`, saved.text ?? '');
    rec('save PGN after resign', /\[Result "0-1"\]/.test(saved.text ?? '') && / 0-1\s*$/.test(saved.text ?? ''), `file=${saved.name}`);
    await page.shot(shotPath('play-real-resigned'));
    // 2. Black, 1 s: engine first
    L0 = engineLog(LOG).length;
    const t0 = Date.now();
    await P.start({ side: 'b', level: 't1' });
    const first = await P.waitPly(1, 6000);
    s = await P.snap();
    rec('Black: engine moves first promptly', first > 0 && first < 1800, `reply after ${first} ms (+click) status="${s.status}"`);
    rec('Black: board faces Black (h1 top-left)', s.topLeft === 7, `topLeft=${s.topLeft}`);
    await page.shot(shotPath('play-real-black'));
    for (let i = 0; i < 2; i++) { const n = await P.plyCount(); const m = await userMove(i); if (!m.ok) rec('black user move', false, m.u); await P.waitPly(n + 2, 8000); }
    const latB = goLatencies(L0);
    rec('Black: engine searches movetime 1000 within 1150 ms', latB.every((l) => l.go === 'go movetime 1000' && l.ms <= 1150), JSON.stringify(latB));
    const sentB = sent(engineLog(LOG), L0);
    rec('Black: ucinewgame before first go', sentB.slice(0, sentB.findIndex((l) => l.startsWith('go'))).includes('ucinewgame'), '');
    await page.click('#play-resign'); await ui.wait(200);
    const savedB = await savePgn(ui);
    writeFileSync(`${QA}/logs/${process.env.QA_RUN}/play-real-black.pgn`, savedB.text ?? '');
    rec('Black resign -> 1-0', /\[Result "1-0"\]/.test(savedB.text ?? ''), '');
  }
  if (part === 'b') {
    // levels: 3 s, depth 1/4/8
    for (const [level, re, maxMs] of [['t3', /^go movetime 3000$/, 3150], ['d1', /^go depth 1$/, 600], ['d4', /^go depth 4$/, 3000], ['d8', /^go depth 8$/, 20000]]) {
      const L0 = engineLog(LOG).length;
      await P.start({ side: 'b', level });
      const w = await P.waitPly(1, maxMs + 3000);
      const lat = goLatencies(L0);
      rec(`level ${level}: go command + latency`, lat.length === 1 && re.test(lat[0].go) && lat[0].ms <= maxMs, `${JSON.stringify(lat)} uiPly1=${w}ms`);
    }
    // random colour, 8 games
    const sides = [];
    for (let i = 0; i < 8; i++) {
      await P.start({ side: 'random', level: 'd1' });
      await ui.wait(700);
      const s = await P.snap();
      const { headers } = mainUci(s.pgn);
      const human = headers.White === 'You' ? 'w' : headers.Black === 'You' ? 'b' : '?';
      const okOrient = human === 'w' ? s.topLeft === 56 : s.topLeft === 7;
      const okFirst = human === 'b' ? s.ply.length === 1 : s.ply.length === 0;
      sides.push(`${human}${okOrient ? '' : '!ORIENT'}${okFirst ? '' : '!PLY' + s.ply.length}`);
    }
    rec('random colour: both sides occur, orientation + first move right', sides.some((x) => x[0] === 'w') && sides.some((x) => x[0] === 'b') && sides.every((x) => x.length === 1), sides.join(','));
    // headers sanity
    const s = await P.snap();
    rec('headers', null, JSON.stringify(mainUci(s.pgn).headers));
  }
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
console.log('console errors', JSON.stringify(page.errors));
rec('no console errors', page.errors.length === 0);
await page.close(); await server.stop(); await sleep(800);
console.log('left', procCount('durga-v0.1-rc2'), procCount('spy.mjs'), procCount('remote-debugging-port 9472'));
summary();
