// Pure display helpers. Scores here are always from White's point of view.

/** UCI scores are side-to-move; flip them when Black is to move. */
export function whiteScore(score, turn) {
  const sign = turn === 'w' ? 1 : -1;
  if (score.mate !== undefined) {
    // "mate 0" means the side to move is already mated.
    if (score.mate === 0) return { mate: 0, winner: turn === 'w' ? 'b' : 'w' };
    return { mate: sign * score.mate, winner: sign * score.mate > 0 ? 'w' : 'b' };
  }
  return { cp: sign * score.cp || 0 };
}

/** Winning chance of White in percent (display model, see design/DESIGN.md §5). */
export function winPercent(score) {
  if (score.mate !== undefined) return score.winner === 'w' ? 100 : 0;
  const cp = Math.max(-1000, Math.min(1000, score.cp));
  return 100 / (1 + Math.exp(-0.00368208 * cp));
}

export function formatScore(score) {
  if (!score) return '–';
  if (score.mate !== undefined) {
    if (score.mate === 0) return score.winner === 'w' ? '1–0' : '0–1';
    return score.mate > 0 ? `#${score.mate}` : `#−${-score.mate}`;
  }
  const pawns = (Math.abs(score.cp) / 100).toFixed(2);
  if (pawns === '0.00') return pawns;
  return (score.cp > 0 ? '+' : '−') + pawns;
}

/** Unsigned short label for the eval bar. */
export function barLabel(score) {
  if (!score) return '';
  if (score.mate !== undefined) return score.mate ? `#${Math.abs(score.mate)}` : '';
  const pawns = Math.abs(score.cp) / 100;
  return pawns >= 9.95 ? pawns.toFixed(0) : pawns.toFixed(1); // must fit the bar
}

export const leader = (score) =>
  score && (score.mate !== undefined ? score.winner === 'b' : score.cp < 0) ? 'b' : 'w';

export function formatCount(n) {
  if (n === undefined) return '–';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)} k`;
  return String(n);
}

export function formatSpeed(nps) {
  if (nps === undefined) return '–';
  return nps >= 1e6 ? `${(nps / 1e6).toFixed(2)} Mn/s` : `${(nps / 1e3).toFixed(0)} kn/s`;
}

export function formatTime(ms) {
  if (ms === undefined) return '–';
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Convert a UCI line to display tokens: [{ label: "10. Nxb5", uci }].
 * Stops at the first move that is not legal.
 */
export function pvTokens(position, pv) {
  const tokens = [];
  let pos = position;
  for (const text of pv ?? []) {
    const move = pos.parseUci(text);
    if (!move) break;
    let label = pos.san(move);
    if (pos.turn === 'w') label = `${pos.fullmove}. ${label}`;
    else if (!tokens.length) label = `${pos.fullmove}… ${label}`;
    tokens.push({ label, uci: text });
    pos = pos.play(move);
  }
  return tokens;
}
