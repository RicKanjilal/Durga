// Application state and wiring.

import { h, svg, $ } from './dom.js';
import { Game } from './chess/game.js';
import { START_FEN, squareName } from './chess/position.js';
import { parsePgnDatabase, toPgn } from './chess/pgn.js';
import { Board } from './board.js';
import { EngineClient } from './engine-client.js';
import {
  whiteScore, winPercent, formatScore, barLabel, leader, formatCount, formatSpeed, formatTime, pvTokens,
} from './format.js';
import { reviewGame, summarise, annotator, lineForBest, LABELS } from './review.js';
import * as dialogs from './dialogs.js';
import { LEVELS, DEFAULT_LEVEL, outcomeText, takeBack } from './play.js';

const STORE = 'durga-studio';
const load = () => {
  try {
    return JSON.parse(localStorage.getItem(STORE)) ?? {};
  } catch {
    return {};
  }
};
// Saved data may be damaged or from another version: keep only what has the right shape.
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const saved = load();
const pick = (value, valid, fallback) => (valid(value) ? value : fallback);
const oneOf = (...list) => (v) => list.includes(v);
const isBoolean = (v) => typeof v === 'boolean';
const isString = (v) => typeof v === 'string';
const prefs = {
  theme: pick(saved.theme, oneOf('light', 'dark'), matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'),
  board: pick(saved.board, isString, 'slate'),
  arrows: pick(saved.arrows, isBoolean, true),
  flipped: pick(saved.flipped, isBoolean, false),
  engineId: pick(saved.engineId, isString, null),
  // engine id -> {Name: value}
  engineOptions: Object.fromEntries(Object.entries(pick(saved.engineOptions, isObject, {}))
    .filter(([, options]) => isObject(options))
    .map(([id, options]) => [id, Object.fromEntries(Object.entries(options)
      .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v)))])),
  stopMode: pick(saved.stopMode, oneOf('never', 'time', 'depth'), 'never'),
  stopValue: pick(saved.stopValue, (v) => Number.isFinite(v) && v > 0, 10),
};

const state = {
  game: new Game(),
  view: 'analyse', // analyse | review | play
  play: null, // {human, limits, tip, result, thinking}
  engines: [],
  engine: null, // {id, name, options}
  selecting: null, // id of an engine that is starting
  engineError: null, // {text, restart, detail}
  analysisOn: true,
  search: 'idle', // idle | searching | paused | done
  lines: [], // index = multipv - 1
  info: {},
  openLine: -1,
  review: null,
  reviewRun: null, // {cancelled}
  reviewProgress: null,
  reviewSetup: false, // setup row reopened after a finished review
};

const ENGINE_FAILURES = {
  startup: 'The engine did not respond at start-up.',
  unresponsive: 'The engine stopped responding and was closed.',
  crashed: 'Engine stopped unexpectedly.',
  moved: 'This engine is now in use in another window.',
};

const client = new EngineClient({
  onEngines({ engines, default: fallback }) {
    state.engines = engines;
    $('#play-opponent').replaceChildren(...engines.map((e) => h('option', { value: e.id }, e.name)));
    const id = engines.some((e) => e.id === prefs.engineId) ? prefs.engineId : fallback;
    if (id) selectEngine(id);
    else setEngineError('No engine found. Build engine/ or start Studio with --engine, then reload.');
  },
  onEngine(message) {
    state.engine = message;
    state.selecting = null;
    state.engineError = null;
    prefs.engineId = message.id;
    $('#play-opponent').value = message.id;
    if (state.play && !state.play.result) {
      state.game.headers[state.play.human === 'w' ? 'Black' : 'White'] = engineLabel(message);
    }
    persist();
    applyOptions();
    renderEngineHeader();
    refresh();
  },
  onError(error) {
    state.selecting = null;
    setEngineError(ENGINE_FAILURES[error.code] ?? error.message, !state.engine, error.detail);
  },
  onExit({ code, detail }) {
    state.engine = null;
    stopThinking();
    state.reviewRun && (state.reviewRun.cancelled = true);
    setEngineError(ENGINE_FAILURES[code] ?? ENGINE_FAILURES.crashed, true, detail);
  },
  onDisconnect() {
    state.engine = null;
    setEngineError('Lost the connection to the Studio server. Restart it, then reload this page.');
  },
});

const board = new Board($('#board'), (move) => {
  const node = state.game.play(move);
  if (state.view === 'play' && state.play) {
    state.game.promote(node);
    state.play.tip = node;
  }
  positionChanged(true);
});

// ---------------------------------------------------------------- persistence

function persist() {
  const data = { ...prefs, pgn: toPgn(state.game), ply: state.game.pathTo().map((n) => n.uci) };
  try {
    localStorage.setItem(STORE, JSON.stringify(data));
  } catch {
    // Storage full or disabled: autosave is a convenience only.
  }
}

function restoreGame() {
  if (typeof saved.pgn !== 'string') return;
  try {
    const { games } = parsePgnDatabase(saved.pgn);
    if (!games.length) return;
    state.game = games[0];
    for (const uci of Array.isArray(saved.ply) ? saved.ply : []) if (!state.game.playUci(uci)) break;
  } catch {
    state.game = new Game(); // damaged autosave: start clean
  }
}

// ---------------------------------------------------------------- engine

function selectEngine(id) {
  state.selecting = id;
  client.select(id);
}

function setEngineError(text, restart = false, detail = '') {
  state.engineError = { text, restart, detail };
  state.search = 'idle';
  stopThinking();
  clearAnalysis();
  renderAll();
}

function optionValue(name) {
  const option = state.engine?.options.find((o) => o.name.toLowerCase() === name);
  if (!option) return undefined;
  return (prefs.engineOptions[state.engine.id] ?? {})[option.name] ?? option.default;
}

function applyOptions(overrides = {}) {
  if (!state.engine) return;
  const values = { ...(prefs.engineOptions[state.engine.id] ?? {}) };
  const multipv = state.engine.options.find((o) => o.name === 'MultiPV');
  if (multipv && values.MultiPV === undefined) values.MultiPV = Math.min(3, multipv.max ?? 3);
  if (multipv) (prefs.engineOptions[state.engine.id] ??= {}).MultiPV = values.MultiPV;
  // Against a person the engine searches one line: extra lines cost strength.
  const single = state.view === 'play' && multipv ? { MultiPV: 1 } : {};
  client.setOptions({ ...values, ...overrides, ...single }); // "single" must win
}

function analysisLimits() {
  if (prefs.stopMode === 'time') return { movetime: prefs.stopValue * 1000 };
  if (prefs.stopMode === 'depth') return { depth: prefs.stopValue };
  return {};
}

function clearAnalysis() {
  state.lines = [];
  state.info = {};
  state.openLine = -1;
  board.setArrows([]);
}

let debounce = 0;
/** (Re)start or stop live analysis to match the current state. */
function refresh() {
  clearTimeout(debounce);
  if (state.reviewRun) return;
  const over = gameOver();
  const wanted = state.engine && state.analysisOn && state.view === 'analyse' && !over;
  if (!wanted) {
    if (state.search === 'searching') client.cancel();
    state.search = state.analysisOn ? 'idle' : 'paused';
    renderEngine();
    playTurn();
    return;
  }
  state.search = 'searching';
  renderEngine();
  // A short delay avoids a search per keypress while scrolling through moves.
  debounce = setTimeout(runSearch, 80);
}

async function runSearch() {
  const node = state.game.current;
  clearAnalysis();
  const toLine = (info) => ({
    score: whiteScore(info.score, node.position.turn),
    // The engine's bounds are for the side to move; flip them for White.
    bound: info.score.bound && ((info.score.bound === 'lowerbound') === (node.position.turn === 'w') ? '≥' : '≤'),
    depth: info.depth,
    pv: info.pv,
    node,
  });
  let exact = null;
  let last = null;
  try {
    const result = await client.analyse(state.game.uciPosition(node), analysisLimits(), (info) => {
      if (info.multipv === 1 && info.pv?.length) last = info;
      if (info.score.bound) return; // not shown while the search runs
      state.info = { ...state.info, ...info };
      if (!info.pv?.length) return;
      if (info.multipv === 1) exact = info;
      state.lines[info.multipv - 1] = toLine(info);
      schedulePaint();
    });
    if (result.cancelled) return;
    // Line 1 must agree with the move the engine settled on.
    const chosen = lineForBest(exact, last, result.bestmove);
    if (chosen && chosen !== exact) state.lines[0] = toLine(chosen);
    state.search = state.analysisOn ? 'done' : 'paused';
  } catch (error) {
    setEngineError(error.message, true);
    return;
  }
  renderEngine();
}

let painting = null;
/** At most 10 repaints a second. */
function schedulePaint() {
  painting ??= setTimeout(() => {
    painting = null;
    renderEngine();
  }, 100);
}

function toggleAnalysis() {
  if (state.view === 'play') return; // no hints in the middle of a game
  if (state.view !== 'analyse') return setView('analyse');
  const running = state.search === 'searching';
  state.analysisOn = !running;
  if (running) {
    clearTimeout(debounce);
    client.stop();
    state.search = 'paused';
    renderEngine();
  } else refresh();
}

// ---------------------------------------------------------------- game changes

function positionChanged(animate = false) {
  const node = state.game.current;
  clearAnalysis();
  board.show(node.position, { lastMove: node.move, animate });
  limitBoard();
  refresh();
  renderAll();
  persist();
}

function step(action) {
  const before = state.game.current;
  action();
  if (state.game.current !== before) positionChanged(state.game.current.parent === before);
}

function endReview() {
  if (!state.reviewRun) return;
  state.reviewRun.cancelled = true;
  state.reviewRun = null;
  client.cancel();
  restoreEngineOptions();
}

function setGame(game) {
  endReview();
  stopThinking();
  state.play = null;
  state.game = game;
  state.review = null;
  state.reviewProgress = null;
  if (state.engine) {
    client.newGame();
  }
  positionChanged();
}

function openPgn(text) {
  const { games, errors } = parsePgnDatabase(text);
  const usable = games.filter((g) => g.root.children.length || g.startFen !== START_FEN || g.headers.White !== '?');
  if (usable.length === 1 && !errors.length) {
    dialogs.closeDialog();
    return setGame(usable[0]);
  }
  if (usable.length) {
    return dialogs.gamePicker(usable, errors.length, (game) => {
      dialogs.closeDialog();
      setGame(game);
    });
  }
  const error = errors[0];
  if (!error) return dialogs.message('Open PGN', 'No game found in that text.');
  const text_ = error.token
    ? `Couldn't read this PGN at move ${error.moveNumber} (${error.token}).`
    : `Couldn't read this PGN. ${error.message}.`;
  if (!error.partial?.root.children.length) return dialogs.message('Open PGN', text_);
  dialogs.openDialog('Open PGN', h('p', {}, text_), dialogs.buttons(
    dialogs.cancelButton(),
    h('button', {
      class: 'btn primary', type: 'button',
      onclick: () => {
        dialogs.closeDialog();
        setGame(error.partial);
      },
    }, 'Load the moves up to there'),
  ));
}

async function openFile(file) {
  if (!file) return;
  if (file.size > 5e6) return dialogs.message('Open PGN', 'That file is larger than 5 MB.');
  openPgn(await file.text());
}

function savePgn() {
  const annotate = state.review?.moves.length ? annotator(state.review) : undefined;
  const text = toPgn(state.game, annotate);
  const { White, Black } = state.game.headers;
  const name = `${White}-${Black}`.replace(/[^\p{L}\p{N}-]+/gu, '_').replace(/^[_-]+|[_-]+$/g, '') || 'game';
  const url = URL.createObjectURL(new Blob([text], { type: 'application/x-chess-pgn' }));
  h('a', { href: url, download: `${name}.pgn` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------- play

/** Pieces can be moved only by the side whose turn it is to be moved by a person. */
function limitBoard() {
  if (state.view !== 'play') board.allow = null;
  else {
    const { play } = state;
    board.allow = play && !play.result && state.game.current === play.tip ? play.human : 'none';
  }
}

/** False once a node (or one of its ancestors) has been deleted. */
function inTree(node) {
  for (let n = node; n.parent; n = n.parent) if (!n.parent.children.includes(n)) return false;
  return true;
}

/** The name in the engine list: it tells apart builds that report the same UCI name. */
const engineLabel = (engine = state.engine) =>
  state.engines.find((e) => e.id === engine?.id)?.name ?? engine?.name ?? 'Engine';

function stopThinking() {
  if (!state.play?.thinking) return;
  state.play.thinking = null;
  client.cancel();
}

function finishGame(result, reason) {
  stopThinking();
  state.play.result = { result, reason };
  state.game.headers.Result = result;
  limitBoard();
  persist();
}

/** After every change: end the game, or let the engine move if it is its turn. */
async function playTurn() {
  const { play, game } = state;
  if (state.view !== 'play' || !play || play.result) return renderPlay();
  const { tip } = play;
  const status = game.status(tip);
  if (status) {
    finishGame(status.result, status.reason);
    return renderPlay();
  }
  if (!state.engine || tip.position.turn === play.human || game.current !== tip || play.thinking === tip) {
    return renderPlay();
  }
  play.thinking = tip;
  renderPlay();
  try {
    const [result] = await Promise.all([
      client.analyse(game.uciPosition(tip), play.limits, () => {}),
      new Promise((resolve) => setTimeout(resolve, 250)), // an instant reply is hard to follow
    ]);
    if (result.cancelled || state.play !== play || state.game !== game || play.thinking !== tip || play.tip !== tip) return;
    play.thinking = null;
    const viewing = game.current;
    game.goTo(tip);
    const node = game.playUci(result.bestmove);
    if (!node) return setEngineError('The engine returned an illegal move.', true);
    game.promote(node);
    play.tip = node;
    if (viewing === tip) return positionChanged(true);
    // The person is looking at an earlier move: add the reply without pulling them away.
    game.goTo(viewing);
    playTurn(); // the reply may have ended the game
    renderAll();
    persist();
  } catch (error) {
    setEngineError(error.message, true);
  }
}

function startPlay() {
  const side = $('#play-side').value;
  const human = side === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : side;
  const fromHere = $('#play-from-here').checked;
  const game = fromHere ? new Game(state.game.position.toFEN()) : new Game();
  const engineName = engineLabel();
  Object.assign(game.headers, {
    Event: 'Durga Studio game',
    Date: new Date().toISOString().slice(0, 10).replaceAll('-', '.'),
    White: human === 'w' ? 'You' : engineName,
    Black: human === 'b' ? 'You' : engineName,
  });
  setGame(game);
  if (prefs.flipped !== (human === 'b')) flip();
  state.play = { human, limits: LEVELS[$('#play-level').value].limits, tip: game.root, result: null, thinking: null };
  positionChanged();
}

function takeBackMove() {
  const { play } = state;
  if (!play) return;
  stopThinking();
  play.tip = takeBack(state.game, play.tip, play.human);
  play.result = null;
  state.game.headers.Result = '*';
  state.review = null;
  positionChanged();
}

function resign() {
  if (!state.play || state.play.result) return;
  finishGame(state.play.human === 'w' ? '0-1' : '1-0', 'You resigned');
  renderPlay();
  renderStatus();
}

/** Leave the game and analyse it; the moves stay. */
function endGame() {
  stopThinking();
  state.play = null;
  setView('analyse');
}

function renderPlay() {
  const { play } = state;
  const running = Boolean(play && !play.result);
  $('#play-start').textContent = play ? 'New game' : 'Start game';
  $('#play-start').disabled = !state.engine;
  $('#play-controls').hidden = !play;
  $('#play-takeback').disabled = !play || play.tip === state.game.root;
  $('#play-resign').disabled = !running;
  $('#play-analyse').hidden = !play?.result;
  renderStatus();
}

// ---------------------------------------------------------------- review

/** Undo the one-line, one-thread settings a review runs with. */
function restoreEngineOptions() {
  if (state.engine) applyOptions(optionValue('threads') === undefined ? {} : { Threads: optionValue('threads') });
}

async function runReview() {
  if (!state.engine) return;
  if (state.reviewRun) {
    state.reviewRun.cancelled = true;
    client.cancel();
    return;
  }
  const game = state.game;
  if (!game.mainLine().length) return dialogs.message('Game review', 'Play a move on the board, or open a PGN.');
  const run = { cancelled: false };
  state.reviewRun = run;
  state.reviewSetup = false;
  state.review = null;
  state.reviewProgress = { done: 0, total: game.mainLine().length + 1 };
  clearTimeout(debounce);
  client.cancel();
  state.search = 'idle';
  // One line, one thread and a node budget: the same game gets the same verdicts.
  client.setOptions({ MultiPV: 1, Threads: 1 });
  client.newGame();
  renderAll();

  const nodes = Number($('#strength').value) || 1000000;
  let failure = null;
  try {
    const review = await reviewGame(game, (position, onInfo) => client.analyse(position, { nodes }, onInfo), {
      shouldStop: () => run.cancelled || state.game !== game,
      onProgress: ({ done, total, evaluations, moves }) => {
        state.reviewProgress = { done, total };
        state.review = { evaluations: [...evaluations], moves: [...moves], total, engine: state.engine?.name };
        renderReview();
        renderStatus();
      },
    });
    if (state.game === game) state.review = { ...review, engine: state.engine?.name };
  } catch (error) {
    failure = error;
  }
  if (state.reviewRun !== run) return;
  state.reviewRun = null;
  restoreEngineOptions();
  if (failure) setEngineError(failure.message, true);
  refresh();
  renderAll();
}

const critical = () => (state.review?.moves ?? []).filter((m) => m.label || m.note);

function gotoCritical(direction) {
  const current = state.game.current;
  const ply = state.game.mainLine().includes(current) ? current.ply : 0;
  const list = critical();
  const target = direction > 0
    ? list.find((m) => m.node.ply > ply)
    : [...list].reverse().find((m) => m.node.ply < ply);
  if (target) step(() => state.game.goTo(target.node));
}

// ---------------------------------------------------------------- rendering

function renderAll() {
  renderPlayers();
  renderEvalBar();
  renderEngine();
  renderMoves();
  renderReview();
  renderPlay();
}

function renderPlayers() {
  const { headers } = state.game;
  const strip = (color) => {
    const name = headers[color === 'w' ? 'White' : 'Black'];
    const side = color === 'w' ? 'White' : 'Black';
    return name && name !== '?' ? [`${name} `, h('small', {}, side)] : [side];
  };
  $('#player-top').replaceChildren(...strip(prefs.flipped ? 'w' : 'b'));
  $('#player-bottom').replaceChildren(...strip(prefs.flipped ? 'b' : 'w'));
}

const FINAL = new Set(['Checkmate', 'Stalemate', 'Insufficient material']);
/** The rules result when there is nothing left to analyse. */
function gameOver(status = state.game.status()) {
  return status && FINAL.has(status.reason) ? status : null;
}

/** White-view score of the position on the board, if known. */
function currentScore() {
  const node = state.game.current;
  const status = state.game.status();
  if (status && !node.position.legalMoves().length) {
    return status.result === '1/2-1/2' ? { cp: 0 } : { mate: 0, winner: status.result === '1-0' ? 'w' : 'b' };
  }
  if (state.view === 'review') {
    const index = [state.game.root, ...state.game.mainLine()].indexOf(node);
    return state.review?.evaluations[index]?.score ?? null;
  }
  return state.lines[0]?.node === node ? state.lines[0].score : null;
}

function renderEvalBar() {
  const score = currentScore();
  const bar = $('#evalbar');
  bar.style.visibility = state.view === 'play' ? 'hidden' : '';
  bar.classList.toggle('flipped', prefs.flipped);
  bar.classList.toggle('black-better', leader(score) === 'b');
  bar.firstElementChild.style.height = `${score ? winPercent(score) : 50}%`;
  bar.lastElementChild.textContent = barLabel(score);
  bar.setAttribute('aria-valuetext', score ? formatScore(score) : 'no evaluation');
}

function renderEngineHeader() {
  const name = state.engine?.name ?? 'Engine';
  $('#engine-name').textContent = name;
  const parts = [];
  const [threads, hash, lines] = ['threads', 'hash', 'multipv'].map(optionValue);
  if (threads !== undefined) parts.push(`${threads} ${Number(threads) === 1 ? 'thread' : 'threads'}`);
  if (hash !== undefined) parts.push(`${hash} MB`);
  if (lines !== undefined) parts.push(`${lines} ${Number(lines) === 1 ? 'line' : 'lines'}`);
  $('#engine-config').textContent = parts.join(' · ');
  $('#review-engine').textContent = state.engine?.name ?? '';
}

function renderEngine() {
  const searching = state.search === 'searching';
  $('#engine-switch').setAttribute('aria-checked', String(state.analysisOn));
  $('#engine-toggle').textContent = searching ? 'Stop' : 'Resume';
  const over = Boolean(gameOver());
  $('#engine-toggle').disabled = !state.engine || over;
  $('#view-analyse .card').classList.toggle('dimmed', state.search === 'paused');

  const node = state.game.current;
  const lines = state.lines.filter((l) => l?.node === node);
  const info = state.info;
  $('#score').textContent = formatScore(currentScore());
  $('#depth').textContent = info.depth === undefined ? '–' : `${info.depth}${info.seldepth ? ` / ${info.seldepth}` : ''}`;
  $('#nodes').textContent = formatCount(info.nodes);
  $('#speed').textContent = formatSpeed(info.nps);
  $('#time').textContent = formatTime(info.time);

  const wanted = Math.max(1, Math.min(Number(optionValue('multipv') ?? 1), node.position.legalMoves().length || 1));
  const rows = [];
  for (let i = 0; !over && i < Math.min(wanted, 10); i++) rows.push(lineRow(node, lines[i], i));
  const box = $('#lines');
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.row : null;
  box.replaceChildren(...rows);
  if (focused !== null) box.children[focused]?.focus();

  renderArrows();
  renderEvalBar();
  renderStatus();
}

function lineRow(node, line, index) {
  const open = state.openLine === index;
  const tokens = line ? pvTokens(node.position, open ? line.pv : line.pv.slice(0, 12)) : [];
  const spans = tokens.map((token, i) =>
    h(i === 0 ? 'strong' : 'span', {
      onclick: open
        ? (e) => {
            e.stopPropagation();
            playLine(node, tokens.slice(0, i + 1));
          }
        : null,
    }, `${token.label} `));
  return h('div', {
    class: open ? 'pv open' : 'pv',
    role: 'button',
    tabindex: 0,
    'data-row': index,
    'aria-expanded': String(open),
    onclick: () => {
      state.openLine = open ? -1 : index;
      renderEngine();
    },
    onkeydown: (e) => {
      if (e.key !== 'Enter') return;
      state.openLine = open ? -1 : index;
      renderEngine();
    },
  },
    h('span', { class: line && leader(line.score) === 'b' ? 'chip black' : 'chip' }, line ? `${line.bound || ''}${formatScore(line.score)}` : '–'),
    h('span', { class: 'line' }, spans));
}

function playLine(node, tokens) {
  state.game.goTo(node);
  for (const { uci } of tokens) if (!state.game.playUci(uci)) break;
  positionChanged();
}

function arrowFor(position, uci, color, width, opacity) {
  const move = position.parseUci(uci);
  return move ? { from: move.from, to: move.to, color, width, opacity } : null;
}

function renderArrows() {
  const node = state.game.current;
  let arrows = [];
  if (prefs.arrows && state.view === 'analyse') {
    const styles = [['--arrow-best', 0.2, 0.9], ['--arrow-alt', 0.12, 0.55], ['--arrow-alt', 0.09, 0.4]];
    arrows = state.lines.slice(0, 3)
      .map((line, i) => line?.node === node && arrowFor(node.position, line.pv[0], ...styles[i]));
  } else if (prefs.arrows && state.view === 'review') {
    // At a judged move: the position after it, with the better move shown.
    const move = state.review?.moves.find((m) => m.node === node && m.label);
    const best = move && state.review.evaluations[move.index - 1].bestmove;
    if (best) arrows = [arrowFor(node.parent.position, best, '--arrow-review', 0.19, 0.85)];
  }
  board.setArrows(arrows.filter(Boolean));
}

function moveButton(node, verdict, withNumber = false) {
  const before = node.parent.position;
  let number = '';
  if (withNumber) number = before.turn === 'w' ? `${before.fullmove}. ` : `${before.fullmove}… `;
  const nag = { 1: '!', 2: '?', 3: '!!', 4: '??', 5: '!?', 6: '?!' }[node.nags.find((n) => n <= 6)];
  return h('button', {
    class: 'mv',
    type: 'button',
    'aria-current': String(node === state.game.current),
    onclick: () => step(() => state.game.goTo(node)),
  },
    `${number}${node.san}`,
    verdict?.label
      ? h('span', { class: `g-${verdict.label}`, title: LABELS[verdict.label].name }, LABELS[verdict.label].glyph)
      : nag ? h('span', {}, nag) : null);
}

/** A variation as inline text, nested sidelines in parentheses. */
function variationItems(start) {
  const out = [moveButton(start, null, true)];
  let node = start;
  let number = false;
  while (node.children.length) {
    const [main, ...others] = node.children;
    out.push(moveButton(main, null, number || main.parent.position.turn === 'w'));
    number = false;
    for (const other of others) {
      out.push('(', ...variationItems(other), ')');
      number = true;
    }
    node = main;
  }
  return out;
}

function moveList(verdicts) {
  const items = [];
  const byNode = new Map((verdicts ?? []).map((v) => [v.node.id, v]));
  const number = (n) => h('div', { class: 'n' }, String(n));
  const gap = () => h('div', { class: 'gap' }, '…');
  if (state.game.root.comment) items.push(h('div', { class: 'comment' }, state.game.root.comment));

  let column = 0; // 0: expecting White, 1: expecting Black
  for (let node = state.game.root; node.children.length; node = node.children[0]) {
    const [main, ...others] = node.children;
    const { turn, fullmove } = node.position;
    if (turn === 'w') {
      items.push(number(fullmove));
      column = 1;
    } else {
      if (column === 0) items.push(number(fullmove), gap());
      column = 0;
    }
    items.push(moveButton(main, byNode.get(main.id)));
    const comment = main.comment.replace(/\[%[^\]]*\]/g, '').trim();
    if (others.length || comment) {
      if (column === 1) items.push(gap());
      column = 0;
      if (comment) items.push(h('div', { class: 'comment' }, comment));
      for (const other of others) items.push(h('div', { class: 'var' }, variationItems(other)));
    }
  }
  if (!items.length) items.push(h('div', { class: 'empty' }, 'Play a move on the board, or open a PGN.'));
  return items;
}

function keepVisible(list) {
  const current = list.querySelector('[aria-current="true"]');
  if (!current) {
    if (state.game.current === state.game.root) list.scrollTop = 0;
    return;
  }
  const top = current.offsetTop - list.offsetTop;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (top + current.offsetHeight > list.scrollTop + list.clientHeight) {
    list.scrollTop = top + current.offsetHeight - list.clientHeight;
  }
}

function renderMoves() {
  for (const [selector, verdicts] of [['#moves', null], ['#play-moves', null], ['#review-moves', state.review?.moves]]) {
    const list = $(selector);
    const scroll = list.scrollTop;
    list.replaceChildren(...moveList(verdicts));
    list.scrollTop = scroll;
    keepVisible(list);
  }
  const { White, Black, Event } = state.game.headers;
  $('#game-title').textContent = White !== '?' || Black !== '?'
    ? `${White} vs ${Black}${Event !== '?' ? `, ${Event}` : ''}` : '';
  const main = new Set([state.game.root, ...state.game.mainLine()]);
  $('#variation-tools').hidden = main.has(state.game.current);
}

function renderGraph() {
  const { evaluations, moves, total } = state.review;
  const W = 400;
  const H = 112;
  const x = (i) => (i / Math.max(1, total - 1)) * W;
  const y = (i) => H - (winPercent(evaluations[i].score) / 100) * H;
  const parts = [];
  if (evaluations.length) {
    const points = evaluations.map((_, i) => `L${x(i)} ${y(i)}`).join('');
    const area = svg('path', { d: `M0 ${H}${points}L${x(evaluations.length - 1)} ${H}Z` });
    area.style.fill = 'var(--eval-white)';
    parts.push(area);
  }
  if (evaluations.length < total) {
    // Positions not reviewed yet are blank, not "Black is winning".
    const from = x(Math.max(0, evaluations.length - 1));
    const blank = svg('rect', { x: from, y: 0, width: W - from, height: H });
    blank.style.fill = 'var(--surface-2)';
    parts.push(blank);
  }
  parts.push(svg('line', { x1: 0, x2: W, y1: H / 2, y2: H / 2, stroke: '#8a8f99', 'stroke-dasharray': '3 3', 'vector-effect': 'non-scaling-stroke' }));
  const index = [state.game.root, ...state.game.mainLine()].indexOf(state.game.current);
  if (index >= 0) {
    const cursor = svg('line', { x1: x(index), x2: x(index), y1: 0, y2: H, 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' });
    cursor.style.stroke = 'var(--accent)';
    parts.push(cursor);
  }
  for (const move of moves.filter((m) => m.label)) {
    const dot = svg('circle', { cx: x(move.index), cy: y(move.index), r: 4 });
    dot.style.fill = `var(--${move.label})`;
    parts.push(dot);
  }
  $('#graph').replaceChildren(...parts);
}

function renderSummary() {
  const summary = summarise(state.review.moves);
  const cell = (text, cls) => h('span', { class: cls }, String(text));
  const pct = (v) => (v === null ? '–' : `${Math.round(v)}%`);
  const rows = [cell('Summary', 'head'), cell('White', 'head'), cell('Black', 'head'),
    h('span', { class: 'label', title: 'Accuracy (estimate)' }, 'Accuracy (est.)'),
    cell(pct(summary.w.accuracy), 'acc'), cell(pct(summary.b.accuracy), 'acc')];
  for (const [key, { glyph, name }] of Object.entries(LABELS)) {
    rows.push(cell(`${glyph} ${name}`, `label g-${key}`), cell(summary.w[key]), cell(summary.b[key]));
  }
  $('#summary').replaceChildren(...rows);
}

function renderCompare() {
  const node = state.game.current;
  const move = state.review.moves.find((m) => m.node === node);
  $('#review-compare').hidden = !state.review.moves.length;
  const title = $('#compare-title');
  const box = $('#compare');
  title.className = move?.label ? `g-${move.label}` : '';
  if (!move) {
    title.textContent = `${critical().length} critical moments`;
    box.replaceChildren(h('span', { class: 'note' }, 'Select a move, or press Next to walk through them.'));
    return;
  }
  const before = node.parent.position;
  const name = `${before.fullmove}${before.turn === 'w' ? '.' : '…'}${node.san}`;
  const verdict = move.label ? { inacc: 'an inaccuracy', mistake: 'a mistake', blunder: 'a blunder' }[move.label]
    : move.isBest ? 'the engine’s choice' : 'fine';
  title.textContent = `${name} is ${verdict}`;

  const evalBefore = state.review.evaluations[move.index - 1];
  const evalAfter = state.review.evaluations[move.index];
  const line = (position, evaluation) =>
    h('span', { class: 'line' },
      h('span', { class: leader(evaluation.score) === 'b' ? 'chip black' : 'chip' }, formatScore(evaluation.score)), ' ',
      pvTokens(position, evaluation.pv.slice(0, 8)).map((t) => t.label).join(' '));
  const best = evalBefore.bestmove && before.parseUci(evalBefore.bestmove);
  const content = [h('span', {}, 'Played'), h('b', {}, node.san), line(node.position, evalAfter)];
  if (best) content.push(h('span', {}, 'Best'), h('b', { class: 'g-best' }, before.san(best)), line(before, evalBefore));
  if (move.note) content.push(h('span', { class: 'note' }, move.note));
  box.replaceChildren(...content);
}

function renderReview() {
  const running = Boolean(state.reviewRun);
  // With results on screen the setup row folds away to give them the height.
  const folded = Boolean(state.review) && !running && !state.reviewSetup;
  $('#review-setup').hidden = folded;
  $('#review-again').hidden = !folded;
  $('#review-run').textContent = running ? 'Cancel' : 'Review game';
  $('#review-run').disabled = !state.engine;
  $('#strength').disabled = running;
  const progress = $('#review-progress');
  progress.hidden = !running;
  if (running && state.reviewProgress) {
    progress.firstElementChild.style.width = `${(100 * state.reviewProgress.done) / state.reviewProgress.total}%`;
  }
  $('#review-summary').hidden = !state.review;
  $('#review-compare').hidden = !state.review;
  if (state.review) {
    renderGraph();
    renderSummary();
    renderCompare();
  }
  if (running) renderMoves();
  const node = state.game.current;
  const move = state.view === 'review' && state.review?.moves.find((m) => m.node === node && m.label);
  board.setBadge(move ? {
    square: node.move.to, kind: move.label, glyph: LABELS[move.label].glyph, title: LABELS[move.label].name,
  } : null);
}

function renderStatus() {
  const node = state.game.current;
  const status = state.game.status();
  const over = gameOver(status);
  let dot = 'dot off';
  let text;
  if (state.engineError) {
    dot = 'dot err';
    text = state.engineError.text;
  } else if (state.reviewRun && state.reviewProgress) {
    const { done, total } = state.reviewProgress;
    dot = 'dot';
    text = `Reviewing position ${Math.min(done + 1, total)} of ${total}`;
  } else if (state.view === 'play') {
    const { play } = state;
    if (play?.result) text = outcomeText(play.result, play.human);
    else if (!state.engine) text = 'Starting the engine…';
    else if (!play) text = 'Pick a side and a strength, then start.';
    else if (node !== play.tip) text = 'Earlier position · press → to return to the game';
    else if (play.thinking) {
      dot = 'dot';
      text = `${engineLabel()} is thinking…`;
    } else text = `Your move · you are ${play.human === 'w' ? 'White' : 'Black'}`;
  } else if (state.view === 'review') {
    const moves = state.game.mainLine().length;
    if (state.review) text = `Reviewed ${state.review.evaluations.length} of ${state.review.total} positions · ${state.review.engine ?? ''}`;
    else text = moves ? `Ready to review ${moves + 1} positions.` : 'Open a game, then start the review.';
  } else if (over) {
    text = over.result === '1/2-1/2' ? `${over.reason} · draw` : `${over.reason} · ${over.result === '1-0' ? 'White' : 'Black'} wins`;
  } else if (!state.engine) {
    text = 'Starting the engine…';
  } else if (state.search === 'searching') {
    const side = node.position.turn === 'w' ? 'White' : 'Black';
    const after = node.parent
      ? ` after ${node.parent.position.fullmove}${node.parent.position.turn === 'w' ? '.' : '…'}${node.san}` : '';
    dot = 'dot';
    text = `Analysing position${after} · ${side} to move`;
  } else if (state.search === 'paused') {
    text = 'Analysis paused · press Space to resume';
  } else if (state.search === 'done') {
    text = `Done · depth ${state.info.depth ?? '–'}`;
  } else text = 'Ready';
  // Repetition and the fifty-move rule are claims: analysis carries on.
  if (status && !over && !state.engineError && state.view === 'analyse') text = `${status.reason} · draw · ${text}`;
  $('#status-dot').className = dot;
  if ($('#status').textContent !== text) $('#status').textContent = text;
  $('#restart').hidden = !state.engineError?.restart;
  const detail = state.engineError?.detail ?? '';
  $('#details').hidden = !detail;
  if ($('#details pre').textContent !== detail) $('#details pre').textContent = detail;
}

// ---------------------------------------------------------------- controls

function setView(view) {
  if (state.view === view) return;
  const from = state.view;
  if (from === 'play') stopThinking();
  if (view === 'play') endReview();
  state.view = view;
  for (const name of ['analyse', 'review', 'play']) {
    $(`#view-${name}`).hidden = name !== view;
    $(`#tab-${name}`).setAttribute('aria-selected', String(name === view));
  }
  clearAnalysis();
  if (from === 'play' || view === 'play') restoreEngineOptions();
  if (view === 'play' && state.play) {
    if (inTree(state.play.tip)) state.game.goTo(state.play.tip);
    else state.play = null;
  }
  board.show(state.game.position, { lastMove: state.game.current.move });
  limitBoard();
  refresh();
  renderAll();
}

function applyTheme() {
  document.documentElement.dataset.theme = prefs.theme;
  document.documentElement.dataset.board = prefs.board;
}

function toggleTheme() {
  prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark';
  applyTheme();
  persist();
}

function flip() {
  prefs.flipped = !prefs.flipped;
  board.setFlipped(prefs.flipped);
  renderPlayers();
  renderEvalBar();
  persist();
}

function switchEngine(id) {
  endReview();
  stopThinking();
  prefs.engineId = id;
  state.engine = null;
  state.engineError = null;
  state.search = 'idle';
  clearAnalysis();
  selectEngine(id);
}

function openSettings() {
  dialogs.settingsDialog({
    engines: state.engines,
    engineId: state.engine?.id ?? prefs.engineId,
    options: state.engine?.options ?? [],
    values: prefs.engineOptions[state.engine?.id] ?? {},
    stopMode: prefs.stopMode,
    stopValue: prefs.stopValue,
    board: prefs.board,
  }, ({ engineId, options, stopMode, stopValue, board: theme }) => {
    Object.assign(prefs, { stopMode, stopValue, board: theme });
    applyTheme();
    if (state.reviewRun) state.reviewRun.cancelled = true;
    stopThinking();
    if (engineId && engineId !== (state.engine?.id ?? state.selecting)) {
      switchEngine(engineId);
    } else if (state.engine) {
      const buttons = new Set(state.engine.options.filter((o) => o.type === 'button').map((o) => o.name));
      const remembered = Object.fromEntries(Object.entries(options).filter(([name]) => !buttons.has(name)));
      prefs.engineOptions[state.engine.id] = { ...prefs.engineOptions[state.engine.id], ...remembered };
      applyOptions(options);
      renderEngineHeader();
      refresh();
    }
    renderAll();
    persist();
  });
}

const actions = {
  new: () => setGame(new Game()),
  open: () => dialogs.pgnDialog(openPgn, () => $('#file').click()),
  save: savePgn,
  fen: () => dialogs.fenDialog(state.game.position.toFEN(), (fen) => setGame(new Game(fen))),
  settings: openSettings,
  theme: toggleTheme,
  first: () => step(() => state.game.toStart()),
  prev: () => step(() => state.game.back()),
  next: () => step(() => state.game.forward()),
  last: () => step(() => state.game.toEnd()),
  flip,
  'tab-analyse': () => setView('analyse'),
  'tab-review': () => setView('review'),
  'tab-play': () => setView('play'),
  'play-start': startPlay,
  'play-takeback': takeBackMove,
  'play-resign': resign,
  'play-end': endGame,
  'play-analyse': () => setView('review'),
  'engine-switch': toggleAnalysis,
  'engine-toggle': toggleAnalysis,
  'review-run': runReview,
  'review-again': () => {
    state.reviewSetup = true;
    renderReview();
    $('#strength').focus();
  },
  'critical-prev': () => gotoCritical(-1),
  'critical-next': () => gotoCritical(1),
  promote: () => {
    state.game.promote(state.game.current);
    state.review = null;
    positionChanged();
  },
  'delete-line': () => {
    // Remove the whole sideline, from where it left the main line.
    const main = new Set([state.game.root, ...state.game.mainLine()]);
    let node = state.game.current;
    while (node.parent && !main.has(node.parent)) node = node.parent;
    state.game.remove(node);
    positionChanged();
  },
  restart: () => {
    state.engineError = null;
    renderAll();
    if (prefs.engineId) selectEngine(prefs.engineId);
  },
};
for (const [id, action] of Object.entries(actions)) document.getElementById(id).addEventListener('click', action);

$('#play-level').append(...Object.entries(LEVELS).map(([value, { label }]) =>
  h('option', { value, selected: value === DEFAULT_LEVEL }, label)));
$('#play-opponent').addEventListener('change', (e) => {
  // A game in progress carries on against the newly chosen engine.
  switchEngine(e.target.value);
  renderAll();
});

$('#file').addEventListener('change', (e) => {
  openFile(e.target.files[0]);
  e.target.value = '';
});

$('#graph').addEventListener('pointerdown', (e) => scrub(e));
$('#graph').addEventListener('pointermove', (e) => e.buttons === 1 && scrub(e));
function scrub(event) {
  if (!state.review) return;
  const box = $('#graph').getBoundingClientRect();
  const index = Math.round(((event.clientX - box.left) / box.width) * (state.review.total - 1));
  const nodes = [state.game.root, ...state.game.mainLine()];
  const node = nodes[Math.max(0, Math.min(nodes.length - 1, index))];
  step(() => state.game.goTo(node));
}

const dragHasFiles = (e) => e.dataTransfer?.types.includes('Files');
window.addEventListener('dragover', (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  document.body.classList.add('dragover');
});
window.addEventListener('dragleave', (e) => !e.relatedTarget && document.body.classList.remove('dragover'));
window.addEventListener('drop', (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  document.body.classList.remove('dragover');
  openFile(e.dataTransfer.files[0]);
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') return dialogs.closeDialog();
  if (dialogs.dialogOpen()) return;
  const typing = event.target.closest('input, textarea, select');
  const command = event.ctrlKey || event.metaKey;
  if (command && (event.key === 'o' || event.key === 's')) {
    event.preventDefault();
    return actions[event.key === 'o' ? 'open' : 'save']();
  }
  if (typing || command || event.altKey) return;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const shortcuts = {
    ArrowLeft: actions.prev,
    ArrowRight: actions.next,
    ArrowUp: actions.first,
    ArrowDown: actions.last,
    Home: actions.first,
    End: actions.last,
    ' ': toggleAnalysis,
    f: flip,
    a: () => {
      prefs.arrows = !prefs.arrows;
      renderArrows();
      persist();
    },
    n: () => gotoCritical(1),
    p: () => gotoCritical(-1),
    t: toggleTheme,
    '?': dialogs.shortcutSheet,
  };
  if (!shortcuts[key]) return;
  // Space on a focused button should press that button.
  if (key === ' ' && event.target.closest('button, summary, [role="button"]')) return;
  event.preventDefault();
  shortcuts[key]();
});

// ---------------------------------------------------------------- start

applyTheme();
restoreGame();
board.setFlipped(prefs.flipped);
board.show(state.game.position, { lastMove: state.game.current.move });
renderAll();
client.connect();
