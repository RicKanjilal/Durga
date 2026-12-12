// run3: helpers for Play-tab tests (Rook). Reads game state from the autosave (localStorage) and the DOM.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { QA } from './harness.mjs';

export const RUN = process.env.QA_RUN ?? 'run3';
export const shotPath = (n) => join(QA, 'shots', RUN, `${n}.png`);
const idx = (name) => (name.charCodeAt(1) - 49) * 8 + (name.charCodeAt(0) - 97);
export const sq = (name) => `#board [data-sq="${idx(name)}"]`;

let records = [];
export const rec = (n, ok, d = '') => {
  records.push({ n, ok });
  console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} ${n} ${d}`);
};
export const summary = () => {
  const f = records.filter((r) => r.ok === false).length, p = records.filter((r) => r.ok === true).length;
  console.log(`SUMMARY pass=${p} fail=${f}`);
};

/** Raw log of a hostile/spy engine in this run, as [{pid, t, dir, text}]. */
export function engineLog(name) {
  const file = join(QA, 'logs', RUN, `${name}.log`);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => {
    const m = /^(\d+)\s+(\d+)\s+(\S+)\s?(.*)$/.exec(l);
    return m ? { pid: m[1], t: Number(m[2]), dir: m[3], text: m[4], raw: l } : { raw: l, text: l, dir: '?' };
  });
}
/** Lines sent to the engine ('>' direction) since index `from`. */
export const sent = (log, from = 0) => log.slice(from).filter((l) => l.dir === '>').map((l) => l.text);

export function playHelpers(ui) {
  const { page } = ui;
  const P = {
    async waitFor(js, ms = 8000, step = 50) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        if (await page.eval(js)) return Date.now() - t0;
        await ui.wait(step);
      }
      return -1;
    },
    autosave: () => page.eval(`JSON.parse(localStorage.getItem('durga-studio')||'{}')`),
    /** {pgn, ply(path of the viewed node), status, playMoves, board allow, flipped, buttons} */
    snap: () => page.eval(`(()=>{const s=JSON.parse(localStorage.getItem('durga-studio')||'{}');
      const tl=document.elementFromPoint(document.querySelector('#board').getBoundingClientRect().left+5,document.querySelector('#board').getBoundingClientRect().top+5)?.closest('[data-sq]');
      const b=(id)=>{const e=document.getElementById(id);return e?{hidden:e.hidden||e.closest('[hidden]')!==null,disabled:e.disabled,text:e.textContent}:null};
      return {pgn:s.pgn, ply:s.ply, status:document.querySelector('#status').textContent,
      moves:document.querySelector('#play-moves').innerText.replace(/\\s+/g,' ').trim(),
      topLeft:tl?Number(tl.dataset.sq):null, flipped:s.flipped,
      evalbarVisible:getComputedStyle(document.querySelector('#evalbar')).visibility!=='hidden' && document.querySelector('#evalbar').offsetParent!==null,
      arrows:document.querySelectorAll('#board svg *').length,
      linesVisible:[...document.querySelectorAll('#lines .pv')].filter(e=>e.offsetParent!==null).length,
      scoreVisible:(()=>{const e=document.querySelector('#score');return e&&e.offsetParent!==null?e.textContent:null})(),
      view:[...document.querySelectorAll('.view')].find(v=>!v.hidden)?.id,
      start:b('play-start'),takeback:b('play-takeback'),resign:b('play-resign'),end:b('play-end'),analyse:b('play-analyse'),
      restart:!document.querySelector('#restart').hidden, promo:!!document.querySelector('.promo')}})()`),
    async tab() { await page.click('#tab-play'); await ui.wait(150); },
    async setup({ side = 'w', level = 't1', fromHere = false, opponent = null } = {}) {
      await P.tab();
      if (opponent) await page.eval(`(()=>{const s=document.querySelector('#play-opponent');if(s.value!==${JSON.stringify(opponent)}){s.value=${JSON.stringify(opponent)};s.dispatchEvent(new Event('change'))}return 1})()`);
      await page.eval(`(document.querySelector('#play-side').value=${JSON.stringify(side)},document.querySelector('#play-level').value=${JSON.stringify(level)},document.querySelector('#play-from-here').checked=${fromHere},1)`);
    },
    async start(opts = {}) {
      await P.setup(opts);
      await P.waitFor(`!document.querySelector('#play-start').disabled`, 15000);
      await page.click('#play-start');
      await ui.wait(100);
    },
    /** Drag a move on the board (uci, e.g. e2e4 or a7a8n). Returns true if the autosaved path grew. */
    async move(uci) {
      const before = (await P.autosave()).ply?.length ?? 0;
      await page.drag(sq(uci.slice(0, 2)), sq(uci.slice(2, 4)));
      await ui.wait(120);
      if (uci.length === 5) {
        const names = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' };
        if (await page.eval(`!!document.querySelector('.promo')`)) await page.click(`.promo button[aria-label="${names[uci[4]]}"]`);
        await ui.wait(120);
      }
      return ((await P.autosave()).ply?.length ?? 0) > before;
    },
    plyCount: async () => (await P.autosave()).ply?.length ?? 0,
    /** Wait until the autosaved viewed path has length n. */
    waitPly: (n, ms = 15000) => P.waitFor(`(JSON.parse(localStorage.getItem('durga-studio')||'{}').ply||[]).length===${n}`, ms),
    waitStatus: (re, ms = 15000) => P.waitFor(`${re}.test(document.querySelector('#status').textContent)`, ms),
    mainline: async () => {
      const { pgn } = await P.autosave();
      return pgn;
    },
  };
  return P;
}

// Parse the autosaved PGN with the tested build's own parser: main line as UCI + headers.
const SNAP = process.env.QA_STUDIO ?? join(QA, 'snap3', 'studio');
const { parsePgnDatabase } = await import(join(SNAP, 'web/js/chess/pgn.js'));
export function mainUci(pgn) {
  const { games } = parsePgnDatabase(pgn ?? '');
  const g = games[0];
  if (!g) return { moves: [], headers: {} };
  return { moves: g.mainLine().map((n) => n.uci), headers: g.headers, startFen: g.startFen };
}

const { Position } = await import(join(SNAP, 'web/js/chess/position.js'));
export { Position };
/** Position after the autosaved main line. */
export function positionAfter(pgn) {
  const { moves, startFen } = mainUci(pgn);
  let p = Position.fromFEN(startFen);
  for (const u of moves) p = p.play(p.parseUci(u));
  return p;
}
/** A legal non-promotion move for the side to move (deterministic, prefers quiet moves). */
export function someMove(pos, k = 0) {
  const ms = pos.legalMoves().filter((m) => !m.promotion);
  const quiet = ms.filter((m) => !m.captured);
  const list = quiet.length ? quiet : ms;
  return list.length ? pos.uci(list[k % list.length]) : null;
}

import { execSync } from 'node:child_process';
/** Live fake-engine processes (node .../hostile.mjs <mode>), excluding shells whose command text mentions it. */
export const engineProcs = () => execSync('ps -ww -eo pid,args', { encoding: 'utf8' }).split('\n')
  .filter((l) => /^\s*\d+ node \S*hostile\.mjs /.test(l)).map((l) => l.trim());
