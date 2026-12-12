// Run with --experimental-websocket (see package.json) for the client global.
import { test as nodeTest, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { chmodSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { UciEngine, parseInfo, parseOption, goCommand } from '../server/uci-engine.js';
import { validateRequest, rootMoves } from '../server/session.js';
import { createRegistry } from '../server/registry.js';
import { createStudioServer, resolveAsset } from '../server/server.js';
import { START_FEN } from '../web/js/chess/position.js';

const FAKE = fileURLToPath(new URL('./fake-engine.js', import.meta.url));
chmodSync(FAKE, 0o755);
const spawned = [];
const fake = (mode = 'ok') => {
  const engine = new UciEngine({ path: FAKE, args: [mode] });
  spawned.push(engine);
  return engine;
};
// Every test has a hard limit, and no engine outlives the file.
const test = (name, options, fn) =>
  typeof options === 'function'
    ? nodeTest(name, { timeout: 20000 }, options)
    : nodeTest(name, { timeout: 20000, ...options }, fn);
after(() => spawned.forEach((engine) => engine._kill()));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('info lines are parsed, including mate and bounds', () => {
  assert.deepEqual(
    parseInfo('info depth 7 seldepth 9 multipv 2 score cp -31 upperbound nodes 10 nps 100 hashfull 1 time 5 pv e7e5 g1f3'),
    { depth: 7, seldepth: 9, multipv: 2, score: { cp: -31, bound: 'upperbound' }, nodes: 10, nps: 100, hashfull: 1, time: 5, pv: ['e7e5', 'g1f3'] },
  );
  assert.deepEqual(parseInfo('info depth 1 score mate -2 pv a2a3').score, { mate: -2 });
  assert.equal(parseInfo('info depth 1 currmove e2e4'), null);
  assert.equal(parseInfo('info string score cp 5'), null);
});

test('option lines with spaces in names are parsed', () => {
  assert.deepEqual(parseOption('option name Move Overhead type spin default 10 min 0 max 5000'), {
    name: 'Move Overhead', type: 'spin', default: 10, min: 0, max: 5000,
  });
  assert.deepEqual(parseOption('option name Style type combo default A var A var B'), {
    name: 'Style', type: 'combo', default: 'A', vars: ['A', 'B'],
  });
});

test('go command', () => {
  assert.equal(goCommand({}), 'go infinite');
  assert.equal(goCommand({ depth: 12, movetime: 500 }), 'go depth 12 movetime 500');
  assert.equal(goCommand({ searchmoves: ['e2e4'] }), 'go infinite searchmoves e2e4');
});

test('requests are validated and rebuilt before reaching the engine', () => {
  const ok = validateRequest({ fen: START_FEN, moves: ['e2e4', 'e7e5'], limits: { depth: '8', evil: 1 } });
  assert.deepEqual(ok, { fen: START_FEN, moves: ['e2e4', 'e7e5'], limits: { depth: 8 } });
  assert.throws(() => validateRequest({ fen: 'nonsense' }));
  assert.throws(() => validateRequest({ fen: START_FEN, moves: ['e2e5'] }), /illegal/);
  assert.throws(() => validateRequest({ fen: START_FEN, moves: ['e2e4\nquit'] }), /illegal/);
  assert.throws(() => validateRequest({ fen: `${START_FEN}\nquit` }));
});

test('lines are checked against the position searched', () => {
  const legal = rootMoves({ fen: START_FEN, moves: ['e2e4'] });
  assert.ok(legal.has('e7e5'));
  assert.ok(!legal.has('e2e4'));
});

test('handshake, search, and stop', async () => {
  const engine = fake();
  await engine.start();
  assert.equal(engine.name, 'Fake 1.0');
  assert.equal(engine.options.get('move overhead').default, 10);
  const lines = [];
  assert.deepEqual(await engine.analyse({ fen: START_FEN, limits: { depth: 3 } }, (l) => lines.push(l)), {
    bestmove: 'e2e4', ponder: 'e7e5',
  });
  assert.equal(lines.at(-1).depth, 3);

  const infinite = engine.analyse({ fen: START_FEN });
  await sleep(30);
  await engine.stop();
  assert.equal((await infinite).bestmove, 'e2e4');
  await engine.quit();
  assert.equal(engine.alive, false);
});

test('rapid re-analysis never overlaps searches and drops superseded ones', async () => {
  const engine = fake(); // exits with code 3 if position/go arrive mid-search
  await engine.start();
  const seen = [];
  const searches = [1, 2, 3, 4, 5].map((n) => engine.analyse({ fen: START_FEN }, () => seen.push(n)));
  await sleep(40);
  await engine.setOptions({ Hash: 9999, nonsense: 1 });
  const results = await Promise.all(searches);
  assert.ok(engine.alive);
  assert.equal(results.filter((r) => r.cancelled).length, 4);
  assert.deepEqual([...new Set(seen)], [5]);
  await assert.rejects(engine.setOptions({ Style: 'Sneaky' }), /no value/);
  await assert.rejects(engine.setOptions({ Hash: 'abc' }), /number/);
  await engine.quit();
});

test('a stop right after go is not lost on engines that race', { timeout: 15000 }, async () => {
  const engine = fake('racy');
  await engine.start();
  for (let i = 0; i < 10; i++) {
    const sent = once(engine, 'go');
    const search = engine.analyse({ fen: START_FEN });
    await sent; // stop right behind "go"
    await engine.stop();
    assert.ok((await search).bestmove);
  }
  const sentLast = once(engine, 'go');
  const last = engine.analyse({ fen: START_FEN });
  await sentLast;
  await engine.quit();
  await last;
  assert.equal(engine.alive, false);
});

test('crash during search is reported', async () => {
  const engine = fake('crash');
  await engine.start();
  const exit = new Promise((resolve) => engine.once('exit', resolve));
  await assert.rejects(engine.analyse({ fen: START_FEN }), /engine exited/);
  const error = await exit;
  assert.equal(error.code, 'crashed');
  assert.match(error.detail, /code 1[\s\S]*segmentation fault/);
  await assert.rejects(engine.analyse({ fen: START_FEN }), /not running/);
});

test('an engine that ignores stop is killed', { timeout: 15000 }, async () => {
  const engine = fake('deaf');
  await engine.start();
  const search = engine.analyse({ fen: START_FEN });
  const failed = assert.rejects(search, { code: 'unresponsive' });
  await sleep(20);
  await engine.stop();
  await failed;
  assert.equal(engine.alive, false);
});

test('an engine that never says uciok times out', { timeout: 15000 }, async () => {
  await assert.rejects(fake('mute').start(), { code: 'startup', message: /uciok/ });
});

test('a missing binary fails cleanly', async () => {
  await assert.rejects(new UciEngine({ path: '/nonexistent/engine' }).start(), /could not start/);
});

test('static files cannot escape their roots', () => {
  for (const bad of ['/../server/main.js', '/%2e%2e/server/main.js', '/design/../studio/server/main.js', '/design/%2e%2e%2fREADME.md', '/%00.js', '/%']) {
    assert.equal(resolveAsset(bad), null, bad);
  }
  assert.ok(resolveAsset('/js/chess/pgn.js'));
  assert.ok(resolveAsset('/design/tokens.css'));
});

/** Connect and collect messages; `until` waits for one matching a predicate. */
async function client(port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const messages = [];
  let notify = () => {};
  socket.onmessage = (event) => {
    messages.push(JSON.parse(event.data));
    notify();
  };
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let cursor = 0;
  return {
    send: (m) => socket.send(typeof m === 'string' ? m : JSON.stringify(m)),
    async until(match) {
      for (;;) {
        while (cursor < messages.length) {
          const m = messages[cursor++];
          if (match(m)) return m;
        }
        await new Promise((resolve) => (notify = resolve));
      }
    },
    close: () => socket.close(),
  };
}

test('end to end over WebSocket', { timeout: 15000 }, async () => {
  const registry = createRegistry({ extra: [{ name: 'Fake', path: FAKE, args: ['ok'] }], config: null, defaults: false });
  const studio = createStudioServer(registry);
  const port = await studio.listen(0);
  const ws = await client(port);
  assert.deepEqual((await ws.until((m) => m.type === 'engines')).engines, [{ id: 'fake', name: 'Fake' }]);

  ws.send({ type: 'analyse', id: 1, fen: START_FEN });
  assert.match((await ws.until((m) => m.type === 'error')).message, /no engine/);
  ws.send({ type: 'select', engine: '/bin/sh' });
  assert.match((await ws.until((m) => m.type === 'error')).message, /unknown engine/);
  ws.send('{broken');
  await ws.until((m) => m.type === 'error');

  ws.send({ type: 'select', engine: 'fake' });
  assert.equal((await ws.until((m) => m.type === 'engine')).name, 'Fake 1.0');
  // The fake's line starts with e2e4, which must be legal where it is asked.
  ws.send({ type: 'analyse', id: 2, fen: START_FEN, moves: ['d2d4', 'd7d5'], limits: { depth: 3 } });
  assert.equal((await ws.until((m) => m.type === 'info')).id, 2);
  assert.equal((await ws.until((m) => m.type === 'bestmove')).id, 2);
  ws.send({ type: 'analyse', id: 3, fen: START_FEN });
  await ws.until((m) => m.type === 'info' && m.id === 3);
  ws.send({ type: 'stop' });
  assert.equal((await ws.until((m) => m.type === 'bestmove')).id, 3);

  // One process per engine: a second window takes it over.
  const other = await client(port);
  other.send({ type: 'select', engine: 'fake' });
  assert.equal((await ws.until((m) => m.type === 'engineExit')).code, 'moved');
  await other.until((m) => m.type === 'engine');
  other.close();
  ws.close();
  await studio.close();
});

test('two windows selecting one engine at the same moment: only one gets it', { timeout: 15000 }, async () => {
  const registry = createRegistry({ extra: [{ name: 'Fake', path: FAKE, args: ['ok'] }], config: null, defaults: false });
  const studio = createStudioServer(registry);
  const port = await studio.listen(0);
  const windows = [await client(port), await client(port)];
  for (const ws of windows) await ws.until((m) => m.type === 'engines');
  for (const ws of windows) ws.send({ type: 'select', engine: 'fake' });
  const outcomes = await Promise.all(windows.map((ws) => ws.until((m) => m.type === 'engine' || m.type === 'engineExit')));
  assert.deepEqual(outcomes.map((m) => m.type).sort(), ['engine', 'engineExit']);
  for (const ws of windows) ws.close();
  await studio.close();
});

test('foreign Origin and Host are refused', async () => {
  const studio = createStudioServer(createRegistry({ config: null, defaults: false }));
  const port = await studio.listen(0);
  const status = (headers) =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/ws', headers });
      req.on('response', (res) => resolve(res.statusCode));
      req.on('upgrade', (res, socket) => {
        socket.destroy();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
  const upgrade = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13' };
  assert.equal(await status({ ...upgrade, Origin: 'http://evil.example' }), 403);
  assert.equal(await status({ ...upgrade, Host: `evil.example:${port}` }), 403);
  assert.equal(await status({ ...upgrade, Origin: `http://127.0.0.1:${port}` }), 101);
  await studio.close();
});

const DURGA = fileURLToPath(new URL('../../engine/build/durga', import.meta.url));
const BASELINE = fileURLToPath(new URL('../../baseline/cpp/monstrosity', import.meta.url));

test('real engine: baseline VX++ through the bridge', { skip: !existsSync(BASELINE), timeout: 30000 }, async () => {
  const engine = new UciEngine({ path: BASELINE });
  await engine.start();
  assert.match(engine.name, /Monstrosity/);
  const lines = [];
  const mate = '6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1';
  const result = await engine.analyse({ fen: mate, limits: { depth: 5 } }, (l) => lines.push(l));
  assert.equal(result.bestmove, 'a1a8');
  assert.deepEqual(lines.at(-1).score, { mate: 1 });
  const infinite = engine.analyse({ fen: START_FEN, moves: ['e2e4'] });
  await sleep(100);
  // Changing position mid-search deadlocks VX++ unless stop is sent first.
  const next = engine.analyse({ fen: START_FEN, limits: { depth: 4 } });
  assert.ok((await infinite).bestmove);
  assert.ok((await next).bestmove);
  await engine.quit();
});

for (const [name, binary] of [['baseline', BASELINE], ['Durga', DURGA]]) {
  test(`real engine: immediate stop, repeatedly (${name})`, { skip: !existsSync(binary), timeout: 60000 }, async () => {
    const engine = new UciEngine({ path: binary });
    await engine.start();
    for (let i = 0; i < 15; i++) {
      const sent = once(engine, 'go');
      const search = engine.analyse({ fen: START_FEN });
      await sent;
      await engine.stop();
      assert.ok((await search).bestmove);
    }
    await engine.quit();
  });
}

test('real engine: Durga reports MultiPV lines', { skip: !existsSync(DURGA), timeout: 30000 }, async () => {
  const engine = new UciEngine({ path: DURGA });
  await engine.start();
  assert.match(engine.name, /^Durga/);
  await engine.setOptions({ MultiPV: 3 });
  const lines = new Map();
  await engine.analyse({ fen: START_FEN, limits: { depth: 6 } }, (l) => lines.set(l.multipv, l));
  assert.deepEqual([...lines.keys()].sort(), [1, 2, 3]);
  assert.equal(new Set([...lines.values()].map((l) => l.pv[0])).size, 3);
  await engine.quit();
});

test('option text with keywords and junk info numbers are handled', () => {
  assert.equal(parseOption('option name Debug Log File type string default /tmp/x min y').default, '/tmp/x min y');
  assert.equal(parseOption('option name Path type string default <empty>').default, '');
  assert.equal(parseInfo('info depth 1 score cp abc pv e2e4'), null);
  assert.deepEqual(parseInfo('info depth x nodes NaN score cp 12 pv e2e4 junk e7e5'), {
    multipv: 1, score: { cp: 12 }, pv: ['e2e4'],
  });
});

test('output after bestmove is not credited to the next search', async () => {
  const engine = fake('trailing');
  await engine.start();
  await engine.analyse({ fen: START_FEN, limits: { depth: 3 } });
  const lines = [];
  await engine.analyse({ fen: START_FEN, limits: { depth: 3 } }, (l) => lines.push(l));
  assert.deepEqual(lines.map((l) => l.score.cp), [3, 6, 9]);
  await engine.quit();
});

test('a timed search that never ends is stopped', async () => {
  const engine = fake(); // the fake ignores movetime
  await engine.start();
  const result = await engine.analyse({ fen: START_FEN, limits: { movetime: 50 } });
  assert.equal(result.bestmove, 'e2e4');
  await engine.quit();
});

test('real engine: a node-limited search repeats exactly (Durga)', { skip: !existsSync(DURGA), timeout: 30000 }, async () => {
  const engine = new UciEngine({ path: DURGA });
  await engine.start();
  const run = async () => {
    await engine.newGame();
    let last;
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
    const { bestmove } = await engine.analyse({ fen, limits: { nodes: 100000 } }, (l) => (last = l));
    return { bestmove, score: last.score, pv: last.pv, nodes: last.nodes };
  };
  assert.deepEqual(await run(), await run());
  await engine.quit();
});
