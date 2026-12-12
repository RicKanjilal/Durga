#!/usr/bin/env node
// Near-zero-CPU UCI stub for UI review only. Plays legal moves, scores = one-ply material. Not an engine.
import { createInterface } from 'node:readline';
import { Position } from '../../studio/web/js/chess/position.js';

const MODE = process.env.STUB_MODE ?? 'ok'; // ok | mute (no uciok) | crash (exit on go) | deaf (ignores stop)
const VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
const out = line => process.stdout.write(line + '\n');
let pos = Position.start(), multipv = 1, timer = null, best = '0000';

const material = p => { let s = 0; for (let i = 0; i < 64; i++) { const c = p.pieceAt(i); if (c) s += VALUE[c.toLowerCase()] * ((c === c.toUpperCase()) === (p.turn === 'w') ? 1 : -1); } return s; };
const apply = (p, m) => p.play(m) ?? p; // tolerate mutate-or-return
const child = (p, m) => { const c = Position.fromFEN(p.toFEN()); return apply(c, c.parseUci(p.uci(m))); };
const mates = p => p.legalMoves().length === 0 && p.inCheck();

function lines() {
  return pos.legalMoves().map((m, i) => {
    const next = child(pos, m);
    if (mates(next)) return { pv: [pos.uci(m)], mate: 1, key: 1e6 };
    const replies = next.legalMoves();
    let worst = -material(next), reply = replies[0];
    for (const r of replies) { const v = material(child(next, r)); if (v < worst) { worst = v; reply = r; } }
    return { pv: [pos.uci(m), ...(reply ? [next.uci(reply)] : [])], cp: worst, key: worst - i / 1000 };
  }).sort((a, b) => b.key - a.key);
}

function stop() { if (!timer) return; clearTimeout(timer); timer = null; out(`bestmove ${best}`); }

createInterface({ input: process.stdin }).on('line', line => {
  const t = line.trim().split(/\s+/);
  if (t[0] === 'uci') { if (MODE === 'mute') return; out('id name Review stub'); out('id author design review'); out('option name Hash type spin default 16 min 1 max 128'); out('option name Threads type spin default 1 min 1 max 8'); out('option name MultiPV type spin default 1 min 1 max 8'); out('uciok'); }
  else if (t[0] === 'isready') out('readyok');
  else if (line.startsWith('setoption name MultiPV')) multipv = Number(t.at(-1));
  else if (t[0] === 'position') {
    const moves = t.indexOf('moves');
    pos = t[1] === 'startpos' ? Position.start() : Position.fromFEN(t.slice(2, moves < 0 ? t.length : moves).join(' '));
    if (moves >= 0) for (const u of t.slice(moves + 1)) pos = apply(pos, pos.parseUci(u));
  } else if (t[0] === 'go') {
    if (MODE === 'crash') { process.stderr.write('stub: simulated segmentation fault\n'); process.exit(139); }
    const all = lines();
    best = all[0]?.pv[0] ?? '0000';
    all.slice(0, multipv).forEach((l, i) => out(`info depth 2 seldepth 2 multipv ${i + 1} score ${l.mate ? 'mate ' + l.mate : 'cp ' + l.cp} nodes 1234 nps 100000 time 12 pv ${l.pv.join(' ')}`));
    const limited = /movetime|depth|nodes/.test(line);
    timer = setTimeout(limited ? stop : () => {}, limited ? 30 : 3600000);
  } else if (t[0] === 'stop') { if (MODE !== 'deaf') stop(); }
  else if (t[0] === 'quit') process.exit(0);
});
