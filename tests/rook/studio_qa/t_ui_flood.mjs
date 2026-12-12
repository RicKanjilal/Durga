import { startServer, sleep, E, readLog, clearLog, procCount, QA } from './lib/harness.mjs';
import { openUi } from './lib/ui.mjs';
clearLog('flood');
const server = await startServer({ port: 8473, engines: [['flood', E('flood')]] });
const ui = await openUi(server.url);
const { page } = ui;
try {
  await ui.wait(2500);
  console.log('before', JSON.stringify(await ui.state()));
  await page.eval('(document.activeElement.blur(),1)');
  const t = Date.now();
  await page.press('Space');
  for (let i = 0; i < 10; i++) { await ui.wait(300); const s = await ui.state(); console.log(Date.now() - t, s.toggle, s.status, s.score); }
  const log = readLog('flood');
  console.log('stop sent:', (log.match(/> stop/g) ?? []).length, 'bestmove:', (log.match(/< bestmove/g) ?? []).length, 'gos', (log.match(/> go/g) ?? []).length);
  console.log(log.split('\n').filter((l) => / > /.test(l)).slice(-8).join('\n'));
} catch (e) { console.log('STOPPED', e.stack); }
console.log('errors', JSON.stringify(page.errors));
await page.close(); await server.stop(); await sleep(500); console.log('left', procCount('hostile.mjs'));
