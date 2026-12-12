// Injected into the page: records a snapshot on every DOM mutation of score/lines/arrows/moves.
(async () => {
  const { Position } = await import('/js/chess/position.js');
  const PIECE = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };
  const board = () => {
    const b = new Array(64).fill(null);
    for (const cell of document.querySelectorAll('#board [data-sq]')) {
      const m = /, (white|black) (\w+)$/.exec(cell.getAttribute('aria-label') ?? '');
      if (m) { const p = PIECE[m[2]]; b[Number(cell.dataset.sq)] = m[1] === 'white' ? p.toUpperCase() : p; }
    }
    return b;
  };
  const fenOf = (b, turn) => {
    let s = '';
    for (let r = 7; r >= 0; r--) { let e = 0; for (let f = 0; f < 8; f++) { const p = b[r * 8 + f]; if (!p) { e++; continue; } if (e) s += e; e = 0; s += p; } if (e) s += e; if (r) s += '/'; }
    return `${s} ${turn} - - 0 1`;
  };
  const decodeArrow = (path) => {
    const pts = path.getAttribute('d').slice(1, -1).split('L').map((p) => p.split(' ').map(Number));
    const [c, d] = pts[3];
    const sx = (pts[0][0] + pts[6][0]) / 2, sy = (pts[0][1] + pts[6][1]) / 2;
    const ang = Math.atan2(d - sy, c - sx);
    const a = sx - Math.cos(ang) * 0.28, bb = sy - Math.sin(ang) * 0.28;
    const sq = (x, y) => (7 - Math.floor(y)) * 8 + Math.floor(x); // unflipped
    return [sq(a, bb), sq(c, d)];
  };
  const names = 'abcdefgh';
  const sqn = (s) => names[s & 7] + ((s >> 3) + 1);
  window.__samples = [];
  const snap = (why) => {
    const mvs = [...document.querySelectorAll('#moves .mv')];
    const ply = mvs.findIndex((m) => m.getAttribute('aria-current') === 'true') + 1;
    const b = board();
    const turn = ply % 2 ? 'b' : 'w';
    let legal = null;
    try { legal = new Set(Position.fromFEN(fenOf(b, turn)).legalMoves().map((m) => sqn(m.from) + sqn(m.to))); } catch { }
    const arrows = [...document.querySelectorAll('#board svg.arrows path')].map(decodeArrow).map(([f, t]) => sqn(f) + sqn(t));
    window.__samples.push({ t: performance.now(), why, ply, score: document.querySelector('#score').textContent,
      chips: [...document.querySelectorAll('#lines .pv .chip')].map((c) => c.textContent),
      arrows, illegalArrows: legal ? arrows.filter((a) => !legal.has(a) && !/^e1[gc]1|^e8[gc]8/.test(a)) : ['?fen'],
      bar: document.querySelector('#evalbar').lastElementChild.textContent,
      status: document.querySelector('#status').textContent });
  };
  const obs = new MutationObserver(() => snap('mut'));
  for (const sel of ['#score', '#lines', '#board svg.arrows', '#moves', '#evalbar', '#board']) obs.observe(document.querySelector(sel), { childList: true, subtree: true, characterData: true, attributes: true });
  window.__snap = snap;
  return 1;
})()
