import { startServer, connect, sleep, E, procCount } from './lib/harness.mjs';
const server = await startServer({ port: 8472, engines: [['ok', E('ok')], ['weirdopts', E('weirdopts')]] });
const n = (m) => procCount(`hostile.mjs ${m}`);
// 1. rapid selects in one window: wait until quiescent
{
  const c = await connect(8472);
  for (let i = 0; i < 20; i++) c.send({ type: 'select', engine: i % 2 ? 'ok' : 'weirdopts' });
  for (let t = 0; t < 30; t++) { await sleep(500); if (c.messages.filter((m) => m.type === 'engine').length >= 20) break; }
  await sleep(1500);
  const seq = c.messages.filter((m) => m.type === 'engine' || m.type === 'error').map((m) => m.id ?? m.message);
  console.log(`one window, 20 selects: engine msgs=${seq.length} last=${seq.at(-1)} procs ok=${n('ok')} weirdopts=${n('weirdopts')}`);
  c.close(); await sleep(1500);
}
// 2. concurrent selects from two windows, repeated
for (let trial = 0; trial < 5; trial++) {
  const a = await connect(8472), b = await connect(8472);
  await a.wait((m) => m.type === 'engines'); await b.wait((m) => m.type === 'engines');
  a.send({ type: 'select', engine: 'ok' });
  b.send({ type: 'select', engine: 'ok' });
  await sleep(3000);
  const ea = a.messages.filter((m) => m.type === 'engine' || m.type === 'engineExit').map((m) => m.type + (m.code ? ':' + m.code : ''));
  const eb = b.messages.filter((m) => m.type === 'engine' || m.type === 'engineExit').map((m) => m.type + (m.code ? ':' + m.code : ''));
  console.log(`trial ${trial}: procs ok=${n('ok')} A=[${ea}] B=[${eb}]`);
  // do both still own a live engine? try analyse on both
  for (const [name, c] of [['A', a], ['B', b]]) {
    c.send({ type: 'analyse', id: 5, fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', limits: { depth: 2 } });
  }
  await sleep(800);
  console.log(`   bestmove A=${a.messages.some((m) => m.type === 'bestmove')} B=${b.messages.some((m) => m.type === 'bestmove')}`);
  a.close(); b.close(); await sleep(1500);
  console.log(`   after closing both: procs ok=${n('ok')}`);
}
await server.stop(); await sleep(1000);
console.log('left', procCount('hostile.mjs'));
