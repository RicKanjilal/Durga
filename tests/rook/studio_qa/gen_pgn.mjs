// Generates test PGNs into pgn/: random legal long game, 1000-game database, variations/comments game.
import { Game } from '../../../studio/web/js/chess/game.js';
import { toPgn } from '../../../studio/web/js/chess/pgn.js';
import { writeFileSync } from 'node:fs';
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
function randomGame(plies, white = 'Random A', black = 'Random B') {
  const g = new Game();
  g.headers.White = white; g.headers.Black = black; g.headers.Event = 'QA';
  for (let i = 0; i < plies; i++) {
    const moves = g.current.position.legalMoves();
    if (!moves.length) break;
    g.play(moves[Math.floor(rnd() * moves.length)]);
    if (g.status()) break;
  }
  return g;
}
const long = randomGame(130, 'Long White', 'Long Black');
writeFileSync('pgn/random-long.pgn', toPgn(long));
const db = [];
for (let i = 0; i < 1000; i++) db.push(toPgn(randomGame(20 + (i % 60), `W${i}`, `B${i}`)));
writeFileSync('pgn/db1000.pgn', db.join('\n'));
console.log('long plies', long.mainLine().length, 'db bytes', db.join('\n').length);
