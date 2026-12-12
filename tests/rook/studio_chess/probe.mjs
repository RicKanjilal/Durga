import { Position } from '/home/ric/wemmbu/data/projects/durga-38e2/workspace/studio/web/js/chess/position.js';
import { Game } from '/home/ric/wemmbu/data/projects/durga-38e2/workspace/studio/web/js/chess/game.js';
import { parsePgn, parsePgnDatabase, toPgn } from '/home/ric/wemmbu/data/projects/durga-38e2/workspace/studio/web/js/chess/pgn.js';
const t = (name, f) => { try { console.log(name, '=>', JSON.stringify(f())); } catch (e) { console.log(name, 'THROWS', e.constructor.name, e.message); } };
const ep = Position.fromFEN('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 3');
t('parseSan exd6e.p.', () => ep.parseSan('exd6e.p.') && 'ok');
t('parseSan "exd6 e.p."', () => ep.parseSan('exd6 e.p.') && 'ok');
t('huge halfmove', () => Position.fromFEN('4k3/8/8/8/8/8/8/4K3 w - - 1e21 1'.replace('1e21','1'+'0'.repeat(25))).toFEN());
t('fen halfmove 5 fullmove 0', () => Position.fromFEN('4k3/8/8/8/8/8/8/4K3 w - - 5 0').toFEN());
t('fen 1 field kings only', () => Position.fromFEN('4k3/8/8/8/8/8/8/4K3').toFEN());
t('fen 2 fields', () => Position.fromFEN('4k3/8/8/8/8/8/8/4K3 b').toFEN());
t('fen 3 fields', () => Position.fromFEN('4k3/8/8/8/8/8/8/4K3 b -').toFEN());
// long lines
let g = new Game(); for (const s of 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7'.split(' ')) g.playSan(s);
g.toStart(); g.playSan('e4'); g.playSan('e5'); g.toStart(); g.playSan('e4'); g.playSan('c5'); g.playSan('Nf3'); g.back(); g.playSan('Nc3'); g.back(); g.back();
const x = toPgn(g); const lens = x.split('\n').map(l => l.length); console.log('max line', Math.max(...lens)); console.log(x);
// comment with braces
g = new Game(); const n = g.playSan('e4'); n.comment = 'has {braces} and } here'; console.log(toPgn(g));
t('tag trailing backslash', () => parsePgnDatabase('[Event "a\\\\"]\n\n1. e4 *').games[0].headers.Event);
t('tag newline in value', () => parsePgnDatabase('[Event "a\nb"]\n\n1. e4 *').games.length);
const big = '[Event "x"]\n\n' + '1. e4 '.repeat(1) + '(1. d4 '.repeat(20000) + ')'.repeat(20000) + ' e5 *';
t('20000 nested variations parse', () => parsePgnDatabase(big).errors.length);
t('20000 nested export', () => toPgn(parsePgnDatabase(big).games[0]).length);
// result tag vs token mismatch, tag after result w/o blank
t('result mismatch', () => { const g = parsePgn('[Result "1-0"]\n\n1. e4 e5 0-1'); return g.headers.Result; });
t('tag Result absent token absent', () => parsePgn('1. e4 e5').headers.Result);
t('lowercase promo ambiguous', () => { const p = Position.fromFEN('8/P6k/8/8/8/8/8/K7 w - - 0 1'); return [p.parseSan('a8'), p.parseSan('a8=K'), p.parseSan('a7a8q')].map(m=>m&&p.uci(m)); });
t('bxc3 vs Bxc3', () => { const p = Position.fromFEN('4k3/8/8/8/8/2n5/1P2B3/4K3 w - - 0 1'); return [p.parseSan('bxc3'), p.parseSan('Bxc3'), p.parseSan('Bc3'), p.parseSan('b3')].map(m=>m&&p.uci(m)); });
t('Game remove current branch', () => { const g = new Game(); g.playSan('e4'); return g.status(); });
t('gameStatus fifty at mate', () => new Game('7k/5Q2/6K1/8/8/8/8/8 b - - 100 80').status());
t('status 100 halfmove w/ moves', () => new Game('4k3/8/8/8/8/8/R7/4K3 w - - 100 80').status());
t('status 99', () => new Game('4k3/8/8/8/8/8/R7/4K3 w - - 99 80').status());
t('status KB v KB opp', () => new Game('4k3/8/8/8/8/8/5b2/2B1K3 w - - 0 80').status());
