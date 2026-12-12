// Corrupted localStorage on reload.
import { startServer, sleep, E, readLog, clearLog, procCount, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
const server = await startServer({ port: 8473, engines: [['ok', E('ok')]] });
const ui = await openUi(server.url);
const { page } = ui;
const cases = ['{', '5', '"str"', '[]', 'null', '{"pgn":5}', '{"pgn":"garbage ((( {"}', '{"pgn":"1. e4 *","ply":5}', '{"pgn":"1. e4 *","ply":"e2e4"}',
  '{"pgn":"1. e4 *","ply":["zz",null]}', '{"pgn":{"a":1}}', '{"engineOptions":"x"}', '{"engineOptions":{"ok":{"Hash":"999999","MultiPV":"abc","Threads":null}}}',
  '{"stopMode":"time","stopValue":"abc"}', '{"stopMode":"depth","stopValue":-5}', '{"theme":"<x>","board":"nope","flipped":"yes","arrows":0}',
  '{"engineId":"does-not-exist"}', '{"engineOptions":{"ok":{"MultiPV":0}}}'];
try {
  await ui.wait(1200);
  for (const c of cases) {
    clearLog('ok');
    await page.eval(`(localStorage.setItem('durga-studio', ${JSON.stringify(c)}), 1)`);
    const n0 = page.errors.length;
    await page.goto(server.url); await ui.wait(1500);
    const s = await ui.state();
    const squares = await page.eval(`document.querySelectorAll('#board [data-sq]').length`);
    const sent = readLog('ok').split('\n').filter((l) => / > (setoption|go)/.test(l)).map((l) => l.split(' > ')[1]).join(' ; ');
    const errs = page.errors.slice(n0);
    console.log(`${errs.length || squares !== 64 ? 'FAIL' : 'INFO'} localStorage=${c.padEnd(70)} errors=${JSON.stringify(errs)} squares=${squares} status="${s.status}" score=${s.score} | engine got: ${sent.slice(0, 200)}`);
  }
  await page.eval(`(localStorage.clear(), 1)`);
} catch (e) { console.log('SCRIPT STOPPED', e.stack); }
await page.close(); await server.stop(); await sleep(800);
console.log('left', procCount('hostile.mjs'), procCount('remote-debugging-port 9471'));
