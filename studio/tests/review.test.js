import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whiteScore, winPercent, formatScore, formatTime, pvTokens, barLabel } from '../web/js/format.js';
import { judgeMove, labelFor, summarise, reviewGame, annotator, lineForBest } from '../web/js/review.js';
import { parsePgn, toPgn } from '../web/js/chess/pgn.js';
import { Position, START_FEN } from '../web/js/chess/position.js';

test('scores are converted to White\'s point of view', () => {
  assert.deepEqual(whiteScore({ cp: 40 }, 'b'), { cp: -40 });
  assert.deepEqual(whiteScore({ cp: 0 }, 'b'), { cp: 0 });
  assert.deepEqual(whiteScore({ mate: 3 }, 'b'), { mate: -3, winner: 'b' });
  assert.deepEqual(whiteScore({ mate: -2 }, 'b'), { mate: 2, winner: 'w' });
  assert.deepEqual(whiteScore({ mate: 0 }, 'w'), { mate: 0, winner: 'b' });
  assert.equal(formatScore({ cp: 125 }), '+1.25');
  assert.equal(formatScore({ cp: -40 }), '−0.40');
  assert.equal(formatScore({ cp: 0 }), '0.00');
  assert.equal(formatScore({ mate: -3, winner: 'b' }), '#−3');
  assert.equal(winPercent({ cp: 0 }), 50);
  assert.equal(winPercent({ cp: 5000 }), winPercent({ cp: 1000 }));
  assert.equal(winPercent({ mate: 4, winner: 'w' }), 100);
  assert.equal(formatTime(64000), '1:04');
});

test('PV is rendered with move numbers and stops at an illegal move', () => {
  const pos = Position.fromFEN('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
  assert.deepEqual(pvTokens(pos, ['e7e5', 'g1f3', 'a1a5', 'b8c6']).map((t) => t.label), ['1… e5', '2. Nf3']);
});

test('classification thresholds', () => {
  assert.deepEqual([4.99, 5, 9.99, 10, 14.99, 15].map(labelFor), [null, 'inacc', 'inacc', 'mistake', 'mistake', 'blunder']);
});

test('judging a move from the mover\'s side', () => {
  const base = { before: { score: { cp: 0 }, bestmove: 'a2a3' }, after: { score: { cp: 300 } }, played: 'b2b3', legalCount: 20 };
  assert.equal(judgeMove({ ...base, mover: 'b' }).label, 'blunder');
  assert.equal(judgeMove({ ...base, mover: 'w' }).label, null); // the score improved for White
  assert.equal(judgeMove({ ...base, mover: 'b', played: 'a2a3' }).label, null); // engine's choice
  assert.equal(judgeMove({ ...base, mover: 'b', legalCount: 1 }).label, null); // forced
  const missed = judgeMove({
    ...base, mover: 'w', before: { score: { mate: 3, winner: 'w' }, bestmove: 'a2a3' }, after: { score: { cp: 500 } },
  });
  assert.equal(missed.note, 'Missed mate in 3');
  const allows = judgeMove({ ...base, mover: 'w', after: { score: { mate: -2, winner: 'b' } } });
  assert.equal(allows.note, 'Allows mate in 2');
});

const GAME = '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0';

/** Level everywhere, except that 3...Nf6 lets White mate. */
function scripted(calls) {
  return async (position, onInfo) => {
    calls.push(position.moves.length);
    const afterNf6 = position.moves.length === 6;
    onInfo({ multipv: 1, depth: 9, score: afterNf6 ? { mate: 1 } : { cp: 0 }, pv: [] });
    return { bestmove: afterNf6 ? 'h5f7' : 'a2a3' };
  };
}

test('review runs through a game, scoring the mate from the rules', async () => {
  const calls = [];
  const review = await reviewGame(parsePgn(GAME), scripted(calls));
  assert.deepEqual(calls, [0, 1, 2, 3, 4, 5, 6]); // the mated position is not searched
  assert.equal(review.complete, true);
  assert.equal(review.moves.length, 7);
  assert.deepEqual(review.moves.filter((m) => m.label).map((m) => [m.node.san, m.label]), [['Nf6', 'blunder']]);
  assert.equal(review.moves.at(-1).label, null);
  const summary = summarise(review.moves);
  assert.equal(summary.b.blunder, 1);
  assert.equal(summary.w.blunder, 0);
  assert.ok(summary.w.accuracy > summary.b.accuracy);
});

test('cancelling keeps the partial review', async () => {
  let done = 0;
  const review = await reviewGame(parsePgn(GAME), scripted([]), {
    onProgress: (p) => (done = p.done),
    shouldStop: () => done >= 3,
  });
  assert.equal(review.complete, false);
  assert.equal(review.evaluations.length, 3);
  assert.equal(review.moves.length, 2);
});

test('saved PGN carries verdicts and evaluations once', async () => {
  const game = parsePgn(GAME);
  const review = await reviewGame(game, scripted([]));
  const pgn = toPgn(game, annotator(review));
  assert.match(pgn, /Nf6 \$4 \{\[%eval #1\] Allows mate in 1\}/);
  const again = parsePgn(pgn);
  assert.equal(again.root.position.toFEN(), START_FEN);
  const second = await reviewGame(again, scripted([]));
  const resaved = toPgn(again, annotator(second));
  assert.equal(resaved.match(/\$4/g).length, 1);
  assert.equal(resaved.match(/%eval 0\.00/g).length, pgn.match(/%eval 0\.00/g).length);
});

test('bestmove is matched to its line, bound-flagged or not (contract §6.5)', async () => {
  const exact = { multipv: 1, depth: 8, score: { cp: 20 }, pv: ['e2e4'] };
  const bound = { multipv: 1, depth: 9, score: { cp: 60, bound: 'lowerbound' }, pv: ['d2d4'] };
  assert.equal(lineForBest(exact, bound, 'd2d4'), bound);
  assert.equal(lineForBest(exact, bound, 'e2e4'), exact);
  const review = await reviewGame(parsePgn('1. e4 *'), async (position, onInfo) => {
    onInfo(exact);
    onInfo(bound);
    return { bestmove: 'd2d4' };
  });
  assert.deepEqual(review.evaluations[0].pv, ['d2d4']);
  assert.deepEqual(review.evaluations[0].score, { cp: 60 });
  assert.equal(barLabel({ cp: -1020 }), '10');
  assert.equal(barLabel({ cp: 260 }), '2.6');
});
