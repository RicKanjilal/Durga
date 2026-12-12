import { startServer, connect, sleep, E, procCount, procs } from './lib/harness.mjs';
const server = await startServer({ port: 8472, engines: [['ok', E('ok')]] });
const n = () => procCount(`hostile.mjs ok`);
for (let trial = 0; trial < 4; trial++) {
  const a = await connect(8472), b = await connect(8472);
  const sel = (c) => c.send({ type: 'select', engine: 'ok' });
  sel(a); await a.wait((m) => m.type === 'engine');
  sel(b); await b.wait((m) => m.type === 'engine');
  await sleep(300);
  // B owns it now. Both select at the same time (e.g. both tabs press Restart / reload together)
  sel(a); sel(b);
  await sleep(3000);
  const fmt = (c) => c.messages.filter((m) => ['engine', 'engineExit', 'error'].includes(m.type)).map((m) => m.type + (m.code ? ':' + m.code : '')).join(',');
  console.log(`trial ${trial}: procs=${n()} A=[${fmt(a)}] B=[${fmt(b)}]`);
  for (const c of [a, b]) c.send({ type: 'analyse', id: 9, fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', limits: { depth: 2 } });
  await sleep(800);
  console.log(`   both analysing? A=${a.messages.some((m) => m.type === 'bestmove' && m.id === 9)} B=${b.messages.some((m) => m.type === 'bestmove' && m.id === 9)}`);
  a.close(); await sleep(1500);
  console.log(`   after closing A: procs=${n()}`);
  b.close(); await sleep(1500);
  console.log(`   after closing B: procs=${n()}`);
}
await server.stop(); await sleep(1000); console.log('left', procCount('hostile.mjs'));
