// Server-level (WebSocket protocol) robustness tests with hostile fake engines. No real engine search.
import { startServer, connect, sleep, E, procCount, readLog, clearLog, QA } from './lib/harness.mjs';
import { join } from 'node:path';
const MODES = ['ok', 'weirdopts', 'crashmid', 'crashsilent', 'nouciok', 'noready', 'slowstart', 'veryslowstart', 'nobestmove',
  'garbage', 'illegalpv', 'infoafter', 'hugecp', 'multipv-ooo', 'flood', 'slowquit', 'stderr', 'earlybest', 'noinfo', 'nonebest', 'timedhang', 'readysearch', 'latelegal'];
for (const m of MODES) clearLog(m);
const PORT = 8471;
const server = await startServer({ port: PORT, engines: [...MODES.map((m) => [m, E(m)]), ['notexec', join(QA, 'engines', 'notexec.sh')], ['missing', '/nonexistent/engine']] });
console.log('SERVER OUTPUT:', server.output().trim().replace(/\n/g, ' | '));
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const results = [];
const rec = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} ${name} ${detail}`); };
const only = process.argv.slice(2);
const T = async (name, fn) => {
  if (only.length && !only.some((o) => name.includes(o))) return;
  try { await fn(); } catch (e) { rec(name, false, `exception: ${e.message}`); }
};
const hostileCount = (m) => procCount(`hostile.mjs ${m}`);

async function selected(c, id, ms = 15000) {
  c.send({ type: 'select', engine: id });
  return c.wait((m) => (m.type === 'engine' && m.id === id) || m.type === 'error', ms);
}

await T('engines list', async () => {
  const c = await connect(PORT);
  const m = await c.wait((m) => m.type === 'engines');
  rec('engines list excludes non-executable / missing', !m.engines.some((e) => /notexec|missing/.test(e.id)), m.engines.map((e) => e.id).join(','));
  c.close();
});

await T('weird options', async () => {
  const c = await connect(PORT);
  const m = await selected(c, 'weirdopts');
  const byName = Object.fromEntries(m.options.map((o) => [o.name, o]));
  rec('option with spaces in name parsed', !!byName['Move Overhead'], JSON.stringify(byName['Move Overhead']));
  rec('combo default with spaces', byName['Style Of Play']?.default === 'Solid Line' && byName['Style Of Play']?.vars?.length === 3, JSON.stringify(byName['Style Of Play']));
  rec('string default containing " min " keyword', byName['Debug Log File']?.default === '/tmp/x min y', JSON.stringify(byName['Debug Log File']));
  rec('option named "type"', !!byName['type'], JSON.stringify(m.options.find((o) => o.name.startsWith('type'))));
  rec('author passes through as text', true, m.author);
  // set options: combo invalid, string newline, button, spin out of range
  clearLog('weirdopts');
  c.send({ type: 'options', options: { 'Style Of Play': 'Wild', Contempt: 999, 'Clear Hash': true, 'Book File': 'a b c', Hash: -5 } });
  await sleep(500);
  const log = readLog('weirdopts');
  rec('setoption lines sent', /setoption name Contempt value 100/.test(log) && /setoption name Hash value 1\b/.test(log) && /setoption name Clear Hash\n/.test(log),
    log.split('\n').filter((l) => l.includes('setoption')).map((l) => l.replace(/^\d+\s+\d+ /, '')).join(' ; '));
  clearLog('weirdopts');
  c.send({ type: 'options', options: { Contempt: 5, 'Book File': 'x\rquit', Hash: 8 } });
  const err = await c.wait((m) => m.type === 'error', 3000).catch(() => null);
  await sleep(300);
  const log2 = readLog('weirdopts');
  rec('option value with CR rejected', !!err && !/quit/.test(log2), `error=${err?.message}; engine got: ${log2.split('\n').filter((l) => / > /.test(l)).map((l) => l.split(' > ')[1]).join(' ; ')}`);
  rec('partial apply on rejected option set (Contempt sent before error, Hash after not)', null, `${/Contempt value 5/.test(log2)} / ${/Hash value 8/.test(log2)}`);
  // engine still usable after error?
  c.send({ type: 'analyse', id: 77, fen: START, limits: { depth: 2 } });
  const bm = await c.wait((m) => m.type === 'bestmove' && m.id === 77, 4000).catch(() => null);
  rec('engine usable after rejected option', !!bm);
  c.close();
});

await T('nouciok', async () => {
  const c = await connect(PORT);
  const t0 = Date.now();
  const m = await selected(c, 'nouciok', 12000);
  const dt = Date.now() - t0;
  await sleep(300);
  rec('no uciok -> startup error ~5s, process killed', m.type === 'error' && m.code === 'startup' && dt > 4500 && dt < 7000 && hostileCount('nouciok') === 0, `${m.code} ${dt}ms detail=${JSON.stringify(m.detail)} procs=${hostileCount('nouciok')}`);
  c.close();
});

await T('noready', async () => {
  const c = await connect(PORT);
  const t0 = Date.now();
  const m = await selected(c, 'noready', 16000);
  const dt = Date.now() - t0;
  await sleep(300);
  rec('no readyok -> startup error ~10s, killed', m.type === 'error' && m.code === 'startup' && dt > 9500 && dt < 12000 && hostileCount('noready') === 0, `${m.code} ${dt}ms procs=${hostileCount('noready')}`);
  c.close();
});

await T('slowstart', async () => {
  const c = await connect(PORT);
  const t0 = Date.now();
  const m = await selected(c, 'slowstart', 12000);
  rec('4s startup accepted', m.type === 'engine', `${m.type} ${Date.now() - t0}ms`);
  const m2 = await selected(c, 'veryslowstart', 12000);
  await sleep(300);
  rec('7s startup -> startup error and killed', m2.type === 'error' && hostileCount('veryslowstart') === 0, `${m2.type} ${m2.code} procs=${hostileCount('veryslowstart')} slowstart procs=${hostileCount('slowstart')}`);
  c.close();
});

await T('crashmid', async () => {
  const c = await connect(PORT);
  await selected(c, 'crashmid');
  c.send({ type: 'analyse', id: 1, fen: START });
  const m = await c.wait((m) => m.type === 'engineExit' || m.type === 'error', 5000);
  rec('crash during search reported with stderr', m.type === 'engineExit' && m.code === 'crashed' && /segfault/.test(m.detail ?? ''), JSON.stringify({ type: m.type, code: m.code, detail: m.detail }));
  // client asks again without restart: no reply expected; then restart
  c.send({ type: 'analyse', id: 2, fen: START });
  const r = await c.wait((m) => m.id === 2, 1500).catch(() => null);
  rec('analyse after crash (no restart) gets a reply', r ? true : null, r ? JSON.stringify(r) : 'no reply at all (silently dropped; UI relies on engineExit)');
  const s = await selected(c, 'crashmid');
  rec('restart after crash works', s.type === 'engine');
  c.close();
  await sleep(300);
});

await T('crashsilent', async () => {
  const c = await connect(PORT);
  await selected(c, 'crashsilent');
  c.send({ type: 'analyse', id: 1, fen: START });
  const m = await c.wait((m) => m.type === 'engineExit' || m.type === 'error', 5000);
  rec('SIGSEGV reported', m.type === 'engineExit' && m.code === 'crashed', JSON.stringify(m.detail));
  c.close();
});

await T('nobestmove', async () => {
  const c = await connect(PORT);
  await selected(c, 'nobestmove');
  c.send({ type: 'analyse', id: 1, fen: START });
  await sleep(500);
  const t0 = Date.now();
  c.send({ type: 'stop' });
  const m = await c.wait((m) => m.type === 'engineExit' || m.type === 'error', 9000);
  const dt = Date.now() - t0;
  await sleep(200);
  rec('no bestmove after stop -> killed ~5s, reported unresponsive', m.type === 'engineExit' && m.code === 'unresponsive' && dt > 4500 && dt < 6500 && hostileCount('nobestmove') === 0, `${m.type} ${m.code} ${dt}ms procs=${hostileCount('nobestmove')} detail=${JSON.stringify(m.detail)}`);
  // second scenario: new analyse instead of stop (superseding)
  await selected(c, 'nobestmove');
  c.send({ type: 'analyse', id: 3, fen: START });
  await sleep(400);
  const t1 = Date.now();
  c.send({ type: 'analyse', id: 4, fen: START, moves: ['e2e4'] });
  const m2 = await c.wait((m) => m.type === 'engineExit' || m.type === 'error', 9000);
  rec('superseding analyse on deaf engine -> killed and reported', m2.type === 'engineExit' && m2.code === 'unresponsive', `${m2.type} ${m2.code} ${Date.now() - t1}ms`);
  c.close();
});

await T('infoafter', async () => {
  const c = await connect(PORT);
  await selected(c, 'infoafter');
  c.send({ type: 'analyse', id: 1, fen: START, limits: { movetime: 300 } });
  await c.wait((m) => m.type === 'bestmove' && m.id === 1, 3000);
  c.send({ type: 'analyse', id: 2, fen: START, moves: ['e2e4'] });
  await sleep(600);
  c.send({ type: 'stop' });
  await c.wait((m) => m.type === 'bestmove' && m.id === 2, 3000);
  const stale = c.messages.filter((m) => m.type === 'info' && m.id === 2 && (m.line.score?.cp === 99999 || m.line.score?.mate === 1));
  rec('info printed after bestmove (engine violation) not attributed to next search', stale.length === 0 ? true : null,
    stale.length ? `${stale.length} stale lines tagged id 2, e.g. ${JSON.stringify(stale[0].line)}` : '');
  c.close();
});

await T('latelegal', async () => {
  const c = await connect(PORT);
  await selected(c, 'latelegal');
  let slipped = 0, trials = 0;
  for (let i = 0; i < 5; i++) {
    trials++;
    c.send({ type: 'analyse', id: 1000 + 2 * i, fen: START, moves: ['e2e4'], limits: { movetime: 200 } });
    await c.wait((m) => m.type === 'bestmove' && m.id === 1000 + 2 * i, 8000);
    c.send({ type: 'analyse', id: 1001 + 2 * i, fen: START });
    await sleep(400);
    c.send({ type: 'stop' });
    await c.wait((m) => m.type === 'bestmove' && m.id === 1001 + 2 * i, 8000);
    if (c.messages.some((m) => m.type === 'info' && m.id === 1001 + 2 * i && m.line.score?.mate === 1 && m.line.depth === 40)) slipped++;
  }
  rec('late legal info (40 ms after bestmove) attributed to next search', slipped === 0 ? true : null,
    `${slipped}/${trials} trials: stale "score mate 1 pv g1f3" from search on 1.e4 position delivered as output of the next search (startpos)`);
  c.close();
});

await T('garbage', async () => {
  const c = await connect(PORT);
  await selected(c, 'garbage');
  c.send({ type: 'analyse', id: 1, fen: START, limits: { depth: 7 } });
  const m = await c.wait((m) => (m.type === 'bestmove' && m.id === 1) || m.type === 'engineExit', 8000);
  const infos = c.messages.filter((x) => x.type === 'info');
  const weird = infos.filter((x) => x.line.score && (Number.isNaN(x.line.score.cp) || x.line.score.cp === null || Number.isNaN(x.line.depth) || x.line.depth === null));
  rec('garbage output survives, bestmove arrives', m.type === 'bestmove', `bestmove=${m.bestmove}; infos=${infos.length}`);
  rec('garbage info lines with NaN/null numbers forwarded to UI', weird.length === 0 ? true : null, weird.slice(0, 3).map((x) => JSON.stringify(x.line)).join(' '));
  c.close();
});

await T('flood', async () => {
  const c = await connect(PORT);
  await selected(c, 'flood');
  const t0 = Date.now();
  c.send({ type: 'analyse', id: 1, fen: START });
  await sleep(3000);
  const n = c.messages.filter((m) => m.type === 'info').length;
  const t1 = Date.now();
  c.send({ type: 'stop' });
  const m = await c.wait((m) => (m.type === 'bestmove' && m.id === 1) || m.type === 'engineExit', 10000).catch(() => null);
  rec('flood: stop -> bestmove latency', !!m && m.type === 'bestmove' && Date.now() - t1 < 2000, `${n} info msgs forwarded in 3s (${Math.round(n / 3)}/s, no server-side throttling); bestmove after ${Date.now() - t1}ms`);
  c.close();
});

await T('slowquit', async () => {
  const c = await connect(PORT);
  await selected(c, 'slowquit');
  const before = hostileCount('slowquit');
  const t0 = Date.now();
  const m = await selected(c, 'ok');
  await sleep(300);
  rec('engine ignoring quit is killed ~1s after quit when switching', hostileCount('slowquit') === 0 && m.type === 'engine', `before=${before} after=${hostileCount('slowquit')} switch took ${Date.now() - t0}ms`);
  c.close();
});

await T('stderr', async () => {
  const c = await connect(PORT);
  const m = await selected(c, 'stderr');
  c.send({ type: 'analyse', id: 1, fen: START, limits: { depth: 3 } });
  const b = await c.wait((m) => m.type === 'bestmove' || m.type === 'engineExit', 5000).catch(() => null);
  rec('heavy stderr does not block engine', m.type === 'engine' && b?.type === 'bestmove');
  c.close();
});

await T('earlybest', async () => {
  const c = await connect(PORT);
  await selected(c, 'earlybest');
  c.send({ type: 'analyse', id: 1, fen: START });
  const m = await c.wait((m) => m.type === 'bestmove', 3000).catch(() => null);
  rec('early bestmove during infinite forwarded (UI then shows Done)', null, m ? `bestmove forwarded at ${m.bestmove}` : 'not forwarded');
  // stop afterwards must not hang or kill
  c.send({ type: 'stop' });
  await sleep(500);
  c.send({ type: 'analyse', id: 2, fen: START, limits: { depth: 2 } });
  const m2 = await c.wait((m) => (m.type === 'bestmove' && m.id === 2) || m.type === 'engineExit', 3000).catch(() => null);
  rec('engine usable after early bestmove + idle stop', m2?.type === 'bestmove');
  c.close();
});

await T('noinfo', async () => {
  const c = await connect(PORT);
  await selected(c, 'noinfo');
  const t0 = Date.now();
  c.send({ type: 'analyse', id: 1, fen: START });
  await sleep(50);
  c.send({ type: 'stop' });
  const m = await c.wait((m) => m.type === 'bestmove' || m.type === 'engineExit', 4000).catch(() => null);
  rec('engine sending no info: stop still honoured', m?.type === 'bestmove', `${m?.type} after ${Date.now() - t0}ms (START_GRACE hold)`);
  c.close();
});

await T('timedhang', async () => {
  const c = await connect(PORT);
  await selected(c, 'timedhang');
  c.send({ type: 'analyse', id: 1, fen: START, limits: { movetime: 500 } });
  const m = await c.wait((m) => m.type === 'bestmove' || m.type === 'engineExit' || m.type === 'error', 8000).catch(() => null);
  rec('movetime search that never ends: no client watchdog', null, m ? `got ${m.type}` : 'no bestmove/error 8 s after a 500 ms movetime search (no watchdog on bounded searches; a review would stall until Cancel)');
  c.close();
});

await T('readysearch', async () => {
  // engine that does not answer isready during search (contract violation) - setOptions path halts first so fine
  const c = await connect(PORT);
  await selected(c, 'readysearch');
  c.send({ type: 'analyse', id: 1, fen: START });
  await sleep(300);
  c.send({ type: 'options', options: { Hash: 32 } });
  await sleep(500);
  c.send({ type: 'analyse', id: 2, fen: START, limits: { depth: 2 } });
  const m = await c.wait((m) => (m.type === 'bestmove' && m.id === 2) || m.type === 'engineExit', 4000).catch(() => null);
  rec('options during search: stop/bestmove before setoption', m?.type === 'bestmove' && !readLog('readysearch').includes('VIOLATION'));
  c.close();
});

await T('spam analyse/stop', async () => {
  clearLog('ok');
  const c = await connect(PORT);
  await selected(c, 'ok');
  const moves = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6'];
  for (let i = 0; i < 200; i++) {
    c.send({ type: 'analyse', id: 100 + i, fen: START, moves: moves.slice(0, i % 7) });
    if (i % 3 === 0) c.send({ type: 'stop' });
    if (i % 17 === 0) c.send({ type: 'options', options: { MultiPV: 1 + (i % 4), Threads: 1 + (i % 2) } });
    if (i % 29 === 0) c.send({ type: 'newGame' });
  }
  await sleep(4000);
  c.send({ type: 'stop' });
  const last = await c.wait((m) => m.type === 'bestmove' && m.id === 299, 8000).catch(() => null);
  const log = readLog('ok');
  const violations = log.split('\n').filter((l) => l.includes('VIOLATION'));
  const staleInfo = c.messages.filter((m) => m.type === 'info' && m.id < 299).length;
  rec('200 spammed requests: no position/go/setoption during search', violations.length === 0, `violations=${violations.length} ${violations.slice(0, 2).join(' | ')}`);
  rec('spam: final search answered, process count 1', !!last && hostileCount('ok') === 1, `last=${!!last} procs=${hostileCount('ok')}; info msgs for superseded ids=${staleInfo}; go count=${(log.match(/> go/g) ?? []).length}`);
  c.close();
});

await T('select spam', async () => {
  const c = await connect(PORT);
  for (let i = 0; i < 20; i++) c.send({ type: 'select', engine: i % 2 ? 'ok' : 'weirdopts' });
  await c.wait((m) => m.type === 'engine' && m.id === 'ok', 20000).catch(() => null);
  await sleep(1500);
  rec('20 rapid selects: ok=1, weirdopts=0 processes', hostileCount('ok') === 1 && hostileCount('weirdopts') === 0, `ok=${hostileCount('ok')} weirdopts=${hostileCount('weirdopts')}`);
  c.close();
  await sleep(1500);
  rec('socket close -> engine quit', hostileCount('ok') === 0, `ok=${hostileCount('ok')}`);
});

await T('two windows same engine', async () => {
  const a = await connect(PORT);
  const b = await connect(PORT);
  await selected(a, 'ok');
  a.send({ type: 'analyse', id: 1, fen: START });
  await sleep(300);
  await selected(b, 'ok');
  const moved = await a.wait((m) => m.type === 'engineExit', 3000).catch(() => null);
  rec('second window takes engine; first told "moved"; one process', moved?.code === 'moved' && hostileCount('ok') === 1, `moved=${moved?.code} procs=${hostileCount('ok')}`);
  // concurrently select in both
  a.send({ type: 'select', engine: 'ok' });
  b.send({ type: 'select', engine: 'ok' });
  await sleep(3000);
  rec('concurrent select from two windows: process count', hostileCount('ok') <= 1 ? true : false, `procs=${hostileCount('ok')}; a got ${a.messages.filter((m) => m.type === 'engine').length} engine msgs, b ${b.messages.filter((m) => m.type === 'engine').length}`);
  a.close(); b.close();
  await sleep(1500);
});

await T('validation', async () => {
  clearLog('ok');
  const c = await connect(PORT);
  await selected(c, 'ok');
  const probe = async (id, msg) => {
    c.send({ type: 'analyse', id, ...msg });
    const m = await c.wait((m) => m.id === id && (m.type === 'bestmove' || m.type === 'error'), 4000).catch(() => null);
    return m;
  };
  // castling rights without rooks
  let m = await probe(1, { fen: '4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1', limits: { depth: 1 } });
  let log = readLog('ok');
  rec('castling rights without rooks sanitised before engine', /position fen 4k3\/8\/8\/8\/8\/8\/8\/4K3 w - - 0 1/.test(log), (log.match(/> position fen 4k3[^\n]*/) ?? [''])[0]);
  // ep square sanity
  clearLog('ok');
  m = await probe(2, { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq e6 0 1', limits: { depth: 1 } });
  rec('bogus ep square dropped', /RNBQKBNR w KQkq - 0 1/.test(readLog('ok')), (readLog('ok').match(/> position[^\n]*/) ?? [''])[0]);
  for (const [i, fen] of [
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1\nquit', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1 extra',
    '8/8/8/8/8/8/8/8 w - - 0 1', 'kK6/8/8/8/8/8/8/8 w - - 0 1', '4k3/8/8/8/8/8/8/4K2R b K - 0 1 ', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - -1 1',
    '4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1 moves', 'K7/8/8/8/8/8/1q6/k7 w - - 0 1', '4k3/4R3/8/8/8/8/8/2B1K2R b K - 999999 999999',
    'RNBQKBNR/8/8/8/8/8/8/rnbqkbnr w - - 0 1', '3k4/8/8/8/8/8/8/R2QK2R w KQ - 0 1',
  ].entries()) {
    clearLog('ok');
    const r = await probe(10 + i, { fen, limits: { depth: 1 } });
    const sent = (readLog('ok').match(/> position[^\n]*/) ?? ['(nothing sent)'])[0];
    rec(`FEN ${JSON.stringify(fen)}`, null, `${r?.type}${r?.type === 'error' ? ': ' + r.message : ''} | engine got: ${sent}`);
  }
  clearLog('ok');
  m = await probe(40, { fen: START, moves: ['e2e4', 'e7e5'], limits: { depth: -1, movetime: 'abc', nodes: 1e300, searchmoves: ['zz', 'quit'] } });
  rec('bad limits', null, `${m?.type} engine got: ${(readLog('ok').match(/> go[^\n]*/) ?? [''])[0]}`);
  clearLog('ok');
  m = await probe(41, { fen: START, limits: { depth: 9007199254740991 } });
  c.send({ type: 'stop' });
  await sleep(200);
  rec('huge depth passes through', null, `${(readLog('ok').match(/> go[^\n]*/) ?? [''])[0]}`);
  c.close();
  await sleep(500);
});

await T('protocol abuse', async () => {
  const c = await connect(PORT);
  await c.wait((m) => m.type === 'engines');
  c.send('not json');
  c.send('null');
  c.send('{"type":"select","engine":"__proto__"}');
  c.send('{"type":"select","engine":"constructor"}');
  c.send('{"type":"analyse","id":1}');
  c.send('{"type":"options","options":null}');
  c.send('{"type":"stop"}');
  await sleep(500);
  const errs = c.messages.filter((m) => m.type === 'error').map((m) => m.message);
  rec('junk messages answered with errors, server alive', !c.closed, errs.join(' | '));
  // oversized message
  c.send(JSON.stringify({ type: 'analyse', id: 9, fen: START, moves: Array(300000).fill('e2e4') }));
  await sleep(500);
  rec('>1 MB message closes the socket (1009)', c.closed, '');
  const d = await connect(PORT);
  const big = { type: 'analyse', id: 9, fen: START, moves: Array(1999).fill(0).map((_, i) => ['g1f3', 'g8f6', 'f3g1', 'f6g8'][i % 4]) };
  await selected(d, 'ok');
  const t0 = Date.now();
  d.send(big);
  const r = await d.wait((m) => m.id === 9, 5000).catch(() => null);
  d.send({ type: 'stop' });
  rec('1999-move request validated', !!r, `${r?.type} in ${Date.now() - t0}ms`);
  d.close();
  await sleep(500);
});

await T('max sessions', async () => {
  const cs = [];
  for (let i = 0; i < 4; i++) cs.push(await connect(PORT));
  let fifth = null;
  try { fifth = await connect(PORT); } catch (e) { fifth = e; }
  rec('5th session refused (MAX_SESSIONS=4)', fifth instanceof Error, String(fifth?.message ?? 'connected'));
  cs.forEach((c) => c.close());
  await sleep(300);
  let again = null;
  try { again = await connect(PORT); again.close(); again = 'ok'; } catch (e) { again = e.message; }
  rec('sessions freed after close', again === 'ok', again);
});

await server.stop();
await sleep(1500);
rec('server shutdown leaves no hostile engines', procCount('hostile.mjs') === 0, `left=${procCount('hostile.mjs')}`);
const fails = results.filter((r) => r.ok === false).length;
console.log(`\nDONE ${results.length} checks, ${fails} FAIL`);
process.exit(0);
