import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../web/js/chess/game.js';
import { LEVELS, DEFAULT_LEVEL, outcomeText, takeBack } from '../web/js/play.js';

const play = (...moves) => {
  const game = new Game();
  for (const uci of moves) assert.ok(game.playUci(uci));
  return game;
};

test('take back returns the move to the person, whoever moved last', () => {
  const answered = play('e2e4', 'e7e5', 'g1f3', 'b8c6');
  assert.equal(takeBack(answered, answered.current, 'w').ply, 2); // White: undo own move and the reply
  const waiting = play('e2e4', 'e7e5', 'g1f3');
  assert.equal(takeBack(waiting, waiting.current, 'w').ply, 2); // engine still thinking: undo one
  const black = play('e2e4');
  const node = takeBack(black, black.current, 'b'); // only the engine has moved
  assert.equal(node, black.root);
  assert.equal(black.current, black.root);
});

test('outcome is worded from the side the person plays', () => {
  assert.equal(outcomeText({ result: '1-0', reason: 'Checkmate' }, 'w'), 'Checkmate · you win');
  assert.equal(outcomeText({ result: '1-0', reason: 'Checkmate' }, 'b'), 'Checkmate · the engine wins');
  assert.equal(outcomeText({ result: '1/2-1/2', reason: 'Stalemate' }, 'b'), 'Stalemate · draw');
});

test('every strength level has a limit the bridge accepts', () => {
  assert.ok(LEVELS[DEFAULT_LEVEL]);
  for (const { limits } of Object.values(LEVELS)) assert.ok(limits.depth > 0 || limits.movetime > 0);
});
