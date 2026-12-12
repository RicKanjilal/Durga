// Node side of the differential harness. usage: node harness.mjs in.json out.json
import fs from 'node:fs';
import { Position } from '/home/ric/wemmbu/data/projects/durga-38e2/workspace/studio/web/js/chess/position.js';
import { Game } from '/home/ric/wemmbu/data/projects/durga-38e2/workspace/studio/web/js/chess/game.js';
import { parsePgnDatabase, parsePgn, toPgn } from '/home/ric/wemmbu/data/projects/durga-38e2/workspace/studio/web/js/chess/pgn.js';

const [inp, outp] = process.argv.slice(2);
const cases = JSON.parse(fs.readFileSync(inp, 'utf8'));
const out = {};
const err = (e) => `${e?.constructor?.name}: ${e?.message}`;

out.positions = cases.positions.map((c) => {
  const r = { fen: c.fen };
  try {
    const p = Position.fromFEN(c.fen);
    r.toFEN = p.toFEN();
    const moves = p.legalMoves();
    r.legal = moves.map((m) => p.uci(m));
    r.san = {};
    for (const m of moves) r.san[p.uci(m)] = p.san(m);
    r.parse = (c.variants || []).map(([label, text]) => {
      try { const m = p.parseSan(text); return m ? p.uci(m) : null; } catch (e) { return 'THROW ' + err(e); }
    });
    r.insufficient = p.insufficientMaterial();
    r.check = p.inCheck();
    if (c.perft) r.perft = p.perft(c.perft);
  } catch (e) { r.error = err(e); }
  return r;
});

out.games = cases.games.map((c) => {
  const r = { id: c.id, status: [] };
  try {
    const g = new Game(c.start);
    r.status.push(g.status(g.current));
    for (const u of c.ucis) {
      const n = g.playUci(u);
      if (!n) { r.error = 'illegal uci ' + u; break; }
      r.status.push(g.status(n));
    }
    r.uciPosition = g.uciPosition();
  } catch (e) { r.error = err(e); }
  return r;
});

out.fens = cases.fens.map((f) => {
  const t = Date.now();
  const r = { fen: f };
  try { const p = Position.fromFEN(f); r.ok = true; r.toFEN = p.toFEN(); r.n = p.legalMoves().length; }
  catch (e) { r.ok = false; r.error = err(e); r.custom = e?.constructor?.name === 'FenError'; }
  r.ms = Date.now() - t;
  return r;
});

const gameSummary = (g) => {
  let nodes = 0, comments = [], nagsMain = [];
  const walk = (n) => { for (const c of n.children) { nodes++; if (c.comment) comments.push(c.comment); if (c.startComment) comments.push(c.startComment); walk(c); } };
  walk(g.root);
  if (g.root.comment) comments.push(g.root.comment);
  return {
    headers: g.headers, start: g.startFen, main: g.mainLine().map((n) => n.uci), san: g.mainLine().map((n) => n.san),
    nodes, comments, nags: g.mainLine().map((n) => n.nags),
  };
};
out.pgns = cases.pgns.map((c) => {
  const r = { name: c.name };
  try {
    const db = parsePgnDatabase(c.text);
    r.games = db.games.map((g) => {
      const s = gameSummary(g);
      try { s.export = toPgn(g); } catch (e) { s.exportError = err(e); }
      return s;
    });
    r.errors = db.errors.map((e) => ({ index: e.index, message: e.message, token: e.token, moveNumber: e.moveNumber, partial: e.partial ? gameSummary(e.partial).main : null }));
  } catch (e) { r.thrown = err(e); }
  try { const g = parsePgn(c.text); r.parsePgn = gameSummary(g).main; } catch (e) { r.parsePgnError = err(e); }
  return r;
});
fs.writeFileSync(outp, JSON.stringify(out));
