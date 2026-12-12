import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Position, FenError, START_FEN, parseSquare } from '../web/js/chess/position.js';
import { Game } from '../web/js/chess/game.js';
import { parsePgn, parsePgnDatabase, toPgn, PgnError } from '../web/js/chess/pgn.js';

// Published reference counts (chessprogramming.org "Perft Results").
const PERFT = [
  ['start', START_FEN, 4, 197281],
  ['kiwipete', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', 3, 97862],
  ['endgame', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', 4, 43238],
  ['promotions', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', 3, 9467],
  ['position5', 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', 3, 62379],
  ['position6', 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', 3, 89890],
];

for (const [name, fen, depth, nodes] of PERFT) {
  test(`perft ${name} depth ${depth}`, () => {
    assert.equal(Position.fromFEN(fen).perft(depth), nodes);
  });
}

test('FEN round-trips', () => {
  for (const [, fen] of PERFT) assert.equal(Position.fromFEN(fen).toFEN(), fen);
});

test('FEN rejects impossible positions', () => {
  for (const bad of [
    '',
    'hello',
    '8/8/8/8/8/8/8/8 w - - 0 1', // no kings
    '4k3/8/8/8/8/8/8/3KK3 w - - 0 1', // two kings
    '4k3/8/8/8/8/8/8/P3K3 w - - 0 1', // pawn on rank 1
    '4k3/8/8/8/8/8/8/4K2R b - - 0 1 extra',
    '4k3/4R3/8/8/8/8/8/4K3 w - - 0 1', // side not to move in check
    '4k3/8/8/8/8/8/8/4K3 x - - 0 1',
  ]) {
    assert.throws(() => Position.fromFEN(bad), FenError, bad);
  }
});

test('FEN drops unsupported castling rights and en-passant squares', () => {
  const pos = Position.fromFEN('4k3/8/8/8/8/8/8/4K2R w KQkq e6 0 1');
  assert.equal(pos.toFEN(), '4k3/8/8/8/8/8/8/4K2R w K - 0 1');
});

test('SAN disambiguation, promotion and mate', () => {
  const knights = Position.fromFEN('4k3/8/8/8/8/5N2/8/1N2K3 w - - 0 1');
  assert.equal(knights.san(knights.parseUci('b1d2')), 'Nbd2');
  const rooks = Position.fromFEN('R7/4k3/8/8/8/8/8/R3K3 w - - 0 1');
  assert.equal(rooks.san(rooks.parseUci('a1a4')), 'R1a4');
  const promo = Position.fromFEN('8/P6k/8/8/8/8/8/4K3 w - - 0 1');
  assert.equal(promo.san(promo.parseUci('a7a8n')), 'a8=N');
  assert.equal(promo.parseSan('a8Q').promotion, 'q');
  const mate = Position.fromFEN('6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1');
  assert.equal(mate.san(mate.parseUci('a1a8')), 'Ra8#');
});

test('every legal move survives a SAN round-trip', () => {
  for (const [, fen] of PERFT) {
    const pos = Position.fromFEN(fen);
    for (const move of pos.legalMoves()) {
      assert.equal(pos.parseSan(pos.san(move)), move, `${fen} ${pos.uci(move)}`);
    }
  }
});

test('en passant and castling update the board', () => {
  const game = new Game();
  for (const san of ['e4', 'a6', 'e5', 'd5', 'exd6', 'a5', 'Nf3', 'a4', 'Bc4', 'a3', 'O-O']) {
    assert.ok(game.playSan(san), san);
  }
  assert.equal(game.position.pieceAt(parseSquare('d5')), null);
  assert.equal(game.position.pieceAt(parseSquare('f1')), 'R');
  assert.equal(game.position.castling, 'kq');
});

test('game status: mate, stalemate, repetition, fifty moves, material', () => {
  const mate = new Game();
  for (const san of ['f3', 'e5', 'g4', 'Qh4#']) mate.playSan(san);
  assert.deepEqual(mate.status(), { result: '0-1', reason: 'Checkmate' });
  assert.equal(new Game('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1').status().reason, 'Stalemate');
  assert.equal(new Game('4k3/8/8/8/8/8/8/4KB2 w - - 0 1').status().reason, 'Insufficient material');
  assert.equal(new Game('4k3/8/8/8/8/8/8/R3K3 w - - 100 60').status().reason, 'Fifty-move rule');
  const rep = new Game();
  for (const san of ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1']) rep.playSan(san);
  assert.equal(rep.status(), null);
  rep.playSan('Ng8');
  assert.equal(rep.status().reason, 'Threefold repetition');
});

test('playing a different move creates a variation instead of overwriting', () => {
  const game = new Game();
  game.playSan('e4');
  game.playSan('e5');
  game.back();
  game.playSan('c5');
  assert.deepEqual(game.mainLine().map((n) => n.san), ['e4', 'e5']);
  game.promote(game.current);
  assert.deepEqual(game.mainLine().map((n) => n.san), ['e4', 'c5']);
});

const SAMPLE = `[Event "Test \\"quoted\\""]
[White "A"]
[Black "B"]
[Result "1-0"]

1. e4 {best by test} e5 2. Nf3 (2. f4!? exf4 (2... d5) 3. Nf3) 2... Nc6 $1
3. Bb5 ; Ruy Lopez
a6 4. Ba4 Nf6 5. 0-0 1-0
`;

test('PGN import keeps headers, variations, comments and NAGs', () => {
  const game = parsePgn(SAMPLE);
  assert.equal(game.headers.Event, 'Test "quoted"');
  assert.equal(game.headers.Result, '1-0');
  const main = game.mainLine();
  assert.deepEqual(main.map((n) => n.san), ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O']);
  assert.equal(main[0].comment, 'best by test');
  assert.equal(main[3].nags[0], 1);
  assert.equal(main[4].comment, 'Ruy Lopez');
  const f4 = main[1].children[1];
  assert.equal(f4.san, 'f4');
  assert.deepEqual(f4.nags, [5]);
  assert.deepEqual(f4.children.map((n) => n.san), ['exf4', 'd5']);
});

test('PGN export is stable under re-import', () => {
  const once = toPgn(parsePgn(SAMPLE));
  assert.equal(toPgn(parsePgn(once)), once);
  assert.ok(once.split('\n').every((line) => line.length <= 80));
});

test('PGN with a FEN start position', () => {
  const game = new Game('4k3/8/8/8/8/8/4P3/4K3 b - - 0 30');
  game.playSan('Kd7');
  game.playSan('e4');
  const pgn = toPgn(game);
  assert.match(pgn, /\[SetUp "1"\]/);
  assert.match(pgn, /30\.\.\. Kd7 31\. e4/);
  assert.deepEqual(parsePgn(pgn).mainLine().map((n) => n.san), ['Kd7', 'e4']);
});

test('PGN errors are reported, and do not abort other games', () => {
  assert.throws(() => parsePgn('1. e4 e5 2. Ke3'), PgnError);
  const { games, errors } = parsePgnDatabase(
    '[Event "one"]\n\n1. e4 *\n\n[Event "bad"]\n\n1. e5 *\n\n[Event "three"]\n\n1. d4 *\n',
  );
  assert.deepEqual(games.map((g) => g.headers.Event), ['one', 'three']);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].index, 1);
  assert.throws(() => parsePgn(''), PgnError);
});

test('PGN edge cases: escapes, e.p., wrapping, unclosed comments', () => {
  const tagged = parsePgn('[Event "C:\\Games\\x"]\n\n1. e4 *');
  assert.equal(tagged.headers.Event, 'C:\\Games\\x');
  for (const ep of ['exd6 e.p.', 'exd6e.p.']) {
    const game = parsePgn(`1. e4 a6 2. e5 d5 3. ${ep} cxd6 *`);
    assert.deepEqual(game.mainLine().slice(4).map((n) => n.san), ['exd6', 'cxd6']);
  }
  const long = parsePgn(`1. e4 {${'word '.repeat(60)}[%eval 0.25]} e5 (1... c5 (1... e6 2. d4 d5 3. Nc3 Nf6 4. Bg5 Be7 5. e5 Nfd7)) *`);
  assert.ok(toPgn(long).split('\n').every((line) => line.length <= 80));
  assert.equal(toPgn(parsePgn(toPgn(long))), toPgn(long));
  const { games, errors } = parsePgnDatabase('1. e4 e5 {never closed 2. Nf3 *');
  assert.equal(games.length, 0);
  assert.match(errors[0].message, /never closed/);
  assert.equal(errors[0].partial.mainLine().length, 2);
  assert.throws(() => Position.fromFEN('4k3/8/8/8/8/8/8/4K3 w - - 1234567890123 1'), FenError);
  assert.equal(Position.fromFEN('4k3/8/8/8/8/8/8/4K3 w -').turn, 'w');
});

test('PGN result spellings', () => {
  for (const [written, result] of [['1\u20130', '1-0'], ['0 - 1', '0-1'], ['1/2', '1/2-1/2'], ['1/2-1/2', '1/2-1/2']]) {
    const game = parsePgn(`1. e4 e5 ${written}`);
    assert.equal(game.headers.Result, result, written);
    assert.equal(game.mainLine().length, 2);
  }
  const castled = parsePgn('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. 0-0 Nf6 *');
  assert.equal(castled.mainLine()[6].san, 'O-O');
});
