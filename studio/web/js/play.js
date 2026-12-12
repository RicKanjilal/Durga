// Rules of a game against the engine, kept free of the page so they can be tested.

/** How hard the engine tries. No ratings: these have not been measured. */
export const LEVELS = {
  d1: { label: 'Depth 1 (easiest)', limits: { depth: 1 } },
  d4: { label: 'Depth 4', limits: { depth: 4 } },
  d8: { label: 'Depth 8', limits: { depth: 8 } },
  t1: { label: '1 second per move', limits: { movetime: 1000 } },
  t3: { label: '3 seconds per move', limits: { movetime: 3000 } },
  t10: { label: '10 seconds per move', limits: { movetime: 10000 } },
};
export const DEFAULT_LEVEL = 't1';

/** "Checkmate · you win", for a {result, reason} and the side the person plays. */
export function outcomeText({ result, reason }, human) {
  if (result === '1/2-1/2') return `${reason} · draw`;
  const won = (result === '1-0') === (human === 'w');
  return `${reason} · ${won ? 'you win' : 'the engine wins'}`;
}

/**
 * Remove moves from the end of the game until it is the person's turn again.
 * Returns the new last node.
 */
export function takeBack(game, tip, human) {
  let node = tip;
  while (node.parent) {
    const { parent } = node;
    game.remove(node);
    node = parent;
    if (node.position.turn === human) break;
  }
  game.goTo(node);
  return node;
}
