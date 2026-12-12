// Whole-game review. Classification follows design/DESIGN.md §5.

import { whiteScore, winPercent, formatScore } from './format.js';

export const LABELS = {
  inacc: { name: 'Inaccuracy', glyph: '?!', nag: 6, min: 5 },
  mistake: { name: 'Mistake', glyph: '?', nag: 2, min: 10 },
  blunder: { name: 'Blunder', glyph: '??', nag: 4, min: 15 },
};

export function labelFor(loss) {
  if (loss >= LABELS.blunder.min) return 'blunder';
  if (loss >= LABELS.mistake.min) return 'mistake';
  if (loss >= LABELS.inacc.min) return 'inacc';
  return null;
}

export function moveAccuracy(loss) {
  const value = 103.1668 * Math.exp(-0.04354 * loss) - 3.1669;
  return Math.max(0, Math.min(100, value));
}

/**
 * Judge one move.
 * before/after: { score (White view), bestmove?, pv? } for the positions around it.
 */
export function judgeMove({ before, after, mover, played, legalCount }) {
  const forMover = (score) => (mover === 'w' ? winPercent(score) : 100 - winPercent(score));
  const loss = Math.max(0, forMover(before.score) - forMover(after.score));
  const isBest = before.bestmove === played;
  const forced = legalCount === 1;
  const label = isBest || forced ? null : labelFor(loss);

  const other = mover === 'w' ? 'b' : 'w';
  const mateFor = (score, side) => score.mate !== undefined && score.winner === side;
  let note = null;
  if (mateFor(before.score, mover) && !mateFor(after.score, mover)) {
    note = `Missed mate in ${Math.abs(before.score.mate)}`;
  } else if (mateFor(after.score, other) && !mateFor(before.score, other) && after.score.mate !== 0) {
    note = `Allows mate in ${Math.abs(after.score.mate)}`;
  }
  return { loss, label, note, isBest, accuracy: moveAccuracy(isBest || forced ? 0 : loss) };
}

/** Per-side accuracy and label counts over judged moves. */
export function summarise(moves) {
  const summary = {};
  for (const side of ['w', 'b']) {
    const own = moves.filter((m) => m.mover === side);
    summary[side] = {
      moves: own.length,
      accuracy: own.length ? own.reduce((sum, m) => sum + m.accuracy, 0) / own.length : null,
      inacc: own.filter((m) => m.label === 'inacc').length,
      mistake: own.filter((m) => m.label === 'mistake').length,
      blunder: own.filter((m) => m.label === 'blunder').length,
    };
  }
  return summary;
}

/** Score dictated by the rules for a finished position, else null. */
export function terminalEvaluation(game, node, isLast) {
  const noMoves = !node.position.legalMoves().length;
  const status = noMoves || isLast ? game.status(node) : null;
  if (!status) return null;
  const score =
    status.result === '1/2-1/2' ? { cp: 0 } : { mate: 0, winner: status.result === '1-0' ? 'w' : 'b' };
  return { score, pv: [], bestmove: null, depth: null };
}

/**
 * The info line that describes `bestmove`. An interrupted search may end with a
 * bound-flagged line for a new move (contract §6.5); otherwise the last exact
 * line is the better evaluation.
 */
export function lineForBest(exact, last, bestmove) {
  if (exact?.pv?.[0] === bestmove) return exact;
  if (last?.pv?.[0] === bestmove) return last;
  return exact ?? last;
}

/**
 * Evaluate every main-line position in order.
 * analyse(uciPosition, onInfo) -> Promise<{bestmove} | {cancelled}>
 * Stops early (keeping partial results) when shouldStop() turns true.
 */
export async function reviewGame(game, analyse, { onProgress = () => {}, shouldStop = () => false } = {}) {
  const nodes = [game.root, ...game.mainLine()];
  const evaluations = [];
  const moves = [];
  for (let i = 0; i < nodes.length; i++) {
    if (shouldStop()) break;
    const node = nodes[i];
    let evaluation = terminalEvaluation(game, node, i === nodes.length - 1);
    if (!evaluation) {
      let exact = null;
      let last = null;
      const result = await analyse(game.uciPosition(node), (info) => {
        if (info.multipv !== 1) return;
        last = info;
        if (!info.score.bound) exact = info;
      });
      if (result.cancelled || shouldStop()) break;
      const line = lineForBest(exact, last, result.bestmove);
      if (!line) throw new Error('The engine returned no evaluation');
      evaluation = {
        score: whiteScore(line.score, node.position.turn),
        // Never show a line that starts with a different move than "best".
        pv: line.pv?.[0] === result.bestmove ? line.pv : [result.bestmove],
        bestmove: result.bestmove,
        depth: line.depth ?? null,
      };
    }
    evaluations.push(evaluation);
    if (i > 0) {
      const parent = node.parent.position;
      const judged = judgeMove({
        before: evaluations[i - 1],
        after: evaluation,
        mover: parent.turn,
        played: node.uci,
        legalCount: parent.legalMoves().length,
      });
      moves.push({ node, index: i, mover: parent.turn, ...judged });
    }
    onProgress({ done: i + 1, total: nodes.length, evaluations, moves });
  }
  return { evaluations, moves, total: nodes.length, complete: evaluations.length === nodes.length };
}

/** toPgn annotation callback: verdict NAGs and [%eval] comments. */
export function annotator(review) {
  const byNode = new Map(review.moves.map((m) => [m.node.id, m]));
  return (node) => {
    const move = byNode.get(node.id);
    if (!move) return { nags: node.nags, comment: node.comment };
    const nags = [...node.nags];
    if (move.label && !nags.some((n) => n >= 1 && n <= 6)) nags.push(LABELS[move.label].nag);
    const { score } = review.evaluations[move.index];
    let tag = '';
    if (score.mate === undefined) tag = `[%eval ${(score.cp / 100).toFixed(2)}]`;
    else if (score.mate !== 0) tag = `[%eval #${score.mate}]`;
    const text = node.comment.replace(/\[%eval [^\]]*\]\s*/g, '').trim();
    return { nags, comment: [tag, move.note, text].filter(Boolean).join(' ') };
  };
}

export { formatScore };
