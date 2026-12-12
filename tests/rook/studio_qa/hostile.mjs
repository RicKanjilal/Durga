#!/usr/bin/env node
// Hostile / instrumented fake UCI engine for Studio QA (Rook).
// Usage: hostile.mjs <mode>     Logs every line in/out to logs/<mode>.log (append).
// Scores encode the position: cp = 10*ply + 7 from the side to move's view, so a
// screen value can be traced back to the position it was computed for.
// Records contract violations ("VIOLATION ...") in the log: position/go/setoption while searching.
import { createInterface } from 'node:readline';
import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Position } from '../../../studio/web/js/chess/position.js';

const here = dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2] ?? 'ok';
mkdirSync(join(here, 'logs', process.env.QA_RUN ?? 'run2'), { recursive: true });
const LOG = join(here, 'logs', process.env.QA_RUN ?? 'run2', `${mode}.log`);
const t0 = Date.now();
const log = (s) => appendFileSync(LOG, `${process.pid} ${String(Date.now() - t0).padStart(6)} ${s}\n`);
const out = (line) => { log(`< ${line}`); process.stdout.write(`${line}\n`); };
log(`# start mode=${mode}`);
// run3: script-<name> modes play the move at index `ply` of engines/<mode>.txt (whitespace-separated UCI) when legal.
const scriptFile = join(here, 'engines', `${mode}.txt`);
const script = mode.startsWith('script') && existsSync(scriptFile) ? readFileSync(scriptFile, 'utf8').trim().split(/\s+/) : null;
let goCount = 0;

let pos = Position.start();
let ply = 0;
let multipv = 1;
let searching = false;
let timer = null;
let endTimer = null;
let best = '0000';
let searchNo = 0;
let lastInfoPv = null;

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function pvFrom(p, n) {
  const pv = [];
  let q = p;
  for (let i = 0; i < n; i++) {
    const moves = q.legalMoves();
    if (!moves.length) break;
    const m = moves[(ply + i) % moves.length];
    pv.push(q.uci(m));
    q = q.play(m);
  }
  return pv;
}

function finish(tag = '') {
  if (!searching) return;
  searching = false;
  clearInterval(timer); timer = null;
  clearTimeout(endTimer); endTimer = null;
  out(`bestmove ${best}${tag}`);
  if (mode === 'latelegal') {
    // contract violation that the isready barrier cannot catch: a helper thread's line
    // printed 40 ms after bestmove (readyok already answered), first move legal in the next position
    setTimeout(() => out('info depth 40 seldepth 40 multipv 1 score mate 1 nodes 1 time 1 pv g1f3'), 40);
  }
  if (mode === 'infoafter') {
    // contract violation: stale info after bestmove, with an absurd score
    setTimeout(() => out('info depth 30 multipv 1 score cp 99999 nodes 1 pv a2a3'), 1);
    setTimeout(() => out('info depth 31 multipv 1 score mate 1 nodes 1 pv a2a3'), 60);
  }
}

function emitDepth(depth) {
  const legal = pos.legalMoves();
  if (!legal.length) {
    out(`info depth 0 score ${pos.inCheck() ? 'mate 0' : 'cp 0'}`);
    return;
  }
  const k = Math.min(multipv, legal.length);
  const order = mode === 'multipv-ooo' ? [...Array(k).keys()].reverse() : [...Array(k).keys()];
  for (const i of order) {
    let pv = pvFrom(pos, 4);
    if (i > 0) {
      const m = legal[(ply + i) % legal.length];
      pv = [pos.uci(m), ...pvFrom(pos.play(m), 3)];
    }
    let score = `cp ${10 * ply + 7 - i}`;
    if (mode === 'mate-stm') score = `mate ${3}`;
    if (mode === 'mated-stm') score = `mate -${2}`;
    if (mode === 'hugecp') score = `cp ${depth % 2 ? 2000000000 : -2000000000}`;
    if (mode === 'illegalpv') pv = ['e2e5', 'z9z9', 'a1a1'];
    if (mode === 'garbage' && depth % 3 === 0) {
      out('info depth');
      out('info score cp');
      out('info depth 5 score mate');
      out('info score cp abc pv');
      out(`info depth x score cp 12 pv ${'\u0000ÿ'}`);
      out('bestmovex e2e4');
      out('x'.repeat(200000));
      out('info string 💥 ' + 'y'.repeat(5000));
      process.stdout.write('info depth 3 sco'); // partial line, completed by the next write
    }
    if (i === 0 && script && script[ply]) {
      const sm = pos.parseUci(script[ply]);
      if (sm) pv = [script[ply], ...pvFrom(pos.play(sm), 3)];
      else log(`SCRIPT move ${script[ply]} not legal at ply ${ply}`);
    }
    if (i === 0 && mode === 'illegalbest') pv = ['h5h6'];
    if (i === 0) {
      best = pv[0];
      lastInfoPv = pv;
    }
    out(`info depth ${depth} seldepth ${depth + 2} multipv ${i + 1} score ${score} nodes ${depth * 50000} nps 1000000 time ${depth * 50} pv ${pv.join(' ')}`);
  }
}

function go(line) {
  if (searching) log('VIOLATION go while searching');
  searching = true;
  searchNo++;
  goCount++;
  // run3 hangplay: never answers a limited (game) search and ignores stop.
  if (mode === 'hangplay' && !line.includes('infinite')) { log('# hangplay: swallowing go'); return; }
  // run3 crashplay: segfaults on the Nth limited search (CRASH_AT env, default 2nd).
  if (mode === 'crashplay' && !line.includes('infinite') && goCount >= Number(process.env.CRASH_AT ?? 2)) {
    setTimeout(() => { process.stderr.write('hostile: crash while choosing a move\n'); process.exit(139); }, 150);
    return;
  }
  if (mode === 'crashmid') {
    setTimeout(() => {
      process.stderr.write('hostile: simulated segfault in search\n');
      process.exit(139);
    }, 400);
  }
  if (mode === 'crashsilent') {
    setTimeout(() => process.kill(process.pid, 'SIGSEGV'), 300);
  }
  const t = line.trim().split(/\s+/);
  const num = (k) => (t.includes(k) ? Number(t[t.indexOf(k) + 1]) : null);
  const movetime = num('movetime');
  const depthLimit = num('depth');
  const nodes = num('nodes');
  const legal = pos.legalMoves();
  if (!legal.length) {
    emitDepth(0);
    best = '0000';
    if (mode === 'nonebest') best = '(none)';
    if (!t.includes('infinite') || mode === 'earlybest') finish();
    return;
  }
  if (mode === 'noinfo') {
    best = pos.uci(legal[0]);
    if (!t.includes('infinite')) setTimeout(() => finish(), Math.min(movetime ?? 50, 200));
    return;
  }
  let depth = 0;
  const period = mode === 'flood' ? 1 : 40;
  timer = setInterval(() => {
    if (mode === 'flood') {
      for (let j = 0; j < 20; j++) { depth++; emitDepth(depth); }
    } else {
      depth++;
      emitDepth(depth);
    }
    if (mode === 'earlybest' && depth === 3) finish();
    if (depthLimit && depth >= depthLimit) finish();
    if (nodes && depth * 50000 >= nodes) finish();
  }, period);
  if (movetime && mode !== 'timedhang') endTimer = setTimeout(() => finish(), movetime);
}

createInterface({ input: process.stdin }).on('line', (raw) => {
  const line = raw;
  log(`> ${line}`);
  const t = line.trim().split(/\s+/);
  const cmd = t[0];
  if (mode === 'stderr') for (let i = 0; i < 200; i++) process.stderr.write(`hostile stderr noise ${i} ${'z'.repeat(400)}\n`);
  if (cmd === 'uci') {
    if (mode === 'nouciok') return;
    if (mode === 'slowstart') sleepSync(Number(process.env.SLOW ?? 4000));
    if (mode === 'veryslowstart') sleepSync(7000);
    out(`id name Hostile ${mode}`);
    out('id author Rook <b>bold</b><img src=x onerror=alert(1)>');
    out('option name Hash type spin default 16 min 1 max 64');
    out('option name Threads type spin default 1 min 1 max 4');
    out('option name MultiPV type spin default 1 min 1 max 5');
    if (mode === 'weirdopts' || mode === 'ok') {
      out('option name Move Overhead type spin default 10 min 0 max 5000');
      out('option name Style Of Play type combo default Solid Line var Solid Line var Wild var min');
      out('option name Book File type string default <empty>');
      out('option name Debug Log File type string default /tmp/x min y');
      out('option name Clear Hash type button');
      out('option name Ponder type check default false');
      out('option name Use NNUE type check default true');
      out('option name Weird type unknowntype default 3');
      out('option name Contempt type spin default 0 min -100 max 100');
      out('option name Skill Level type spin default 20 min 0 max 20');
      out('option name type type check default true');
      out('option name <script>alert(1)</script> type check default false');
    }
    out('uciok');
    if (mode === 'chatty') out('info string hello after uciok');
  } else if (cmd === 'isready') {
    if (mode === 'noready') return;
    if (mode === 'readysearch' && searching) return;
    out('readyok');
  } else if (cmd === 'setoption') {
    if (searching) log('VIOLATION setoption while searching');
    const m = /^setoption name (.+?) value (.*)$/.exec(line.trim());
    if (m && m[1].toLowerCase() === 'multipv') multipv = Number(m[2]);
  } else if (cmd === 'ucinewgame') {
    if (searching) log('VIOLATION ucinewgame while searching');
  } else if (cmd === 'position') {
    if (searching) log('VIOLATION position while searching');
    try {
      const mi = t.indexOf('moves');
      pos = t[1] === 'startpos' ? Position.start() : Position.fromFEN(t.slice(2, mi < 0 ? t.length : mi).join(' '));
      ply = 0;
      if (mi >= 0) for (const u of t.slice(mi + 1)) {
        const mv = pos.parseUci(u);
        if (!mv) { log(`BADMOVE ${u}`); break; }
        pos = pos.play(mv); ply++;
      }
      log(`# pos ply=${ply} fen=${pos.toFEN()}`);
    } catch (e) {
      log(`BADFEN ${e.message}`);
    }
  } else if (cmd === 'go') go(line);
  else if (cmd === 'stop') {
    if (mode === 'nobestmove' || mode === 'hangplay') return;
    finish();
  } else if (cmd === 'quit') {
    if (mode === 'slowquit') { log('# ignoring quit'); return; }
    log('# quit');
    process.exit(0);
  }
});
process.stdin.on('end', () => { log('# stdin EOF'); if (mode !== 'slowquit') process.exit(0); });
