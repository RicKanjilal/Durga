// One browser connection: its own engine process and a small JSON protocol.
//
// client -> server
//   {type:"select", engine}                      start / restart an engine
//   {type:"options", options:{Name: value}}
//   {type:"analyse", id, fen, moves?, limits?}   limits: depth|movetime|nodes|searchmoves
//   {type:"stop"} | {type:"newGame"}
// server -> client
//   {type:"engines", engines:[{id,name}], default}
//   {type:"engine", id, name, author, options:[...]}
//   {type:"info", id, line} | {type:"bestmove", id, bestmove, ponder}
//   {type:"engineExit", message} | {type:"error", message, id?}

import { UciEngine } from './uci-engine.js';
import { Position } from '../web/js/chess/position.js';

const MAX_MOVES = 2000;

/**
 * Check a request against the rules before any of it reaches the engine.
 * Only values rebuilt here are forwarded, so nothing can inject UCI commands.
 */
export function validateRequest({ fen, moves = [], limits = {} }) {
  let position = Position.fromFEN(fen);
  const cleanFen = position.toFEN();
  if (!Array.isArray(moves) || moves.length > MAX_MOVES) throw new Error('bad move list');
  const cleanMoves = moves.map((text) => {
    const move = position.parseUci(String(text));
    if (!move) throw new Error(`illegal move ${String(text).slice(0, 8)}`);
    const uci = position.uci(move);
    position = position.play(move);
    return uci;
  });

  const cleanLimits = {};
  for (const key of ['depth', 'movetime', 'nodes']) {
    const n = Math.floor(Number(limits?.[key]));
    if (n > 0 && Number.isSafeInteger(n)) cleanLimits[key] = n;
  }
  if (Array.isArray(limits?.searchmoves)) {
    cleanLimits.searchmoves = limits.searchmoves
      .map((text) => position.parseUci(String(text)))
      .filter(Boolean)
      .map((move) => position.uci(move));
  }
  return { fen: cleanFen, moves: cleanMoves, limits: cleanLimits };
}

export class Session {
  constructor(socket, registry) {
    this.socket = socket;
    this.registry = registry;
    this.engine = null;
    this.engineId = null;
    this.closed = false;
    this._lifecycle = Promise.resolve();

    socket.on('message', (text) => this._receive(text));
    socket.on('close', () => this.dispose());
    this._send({
      type: 'engines',
      engines: registry.list(),
      default: registry.list()[0]?.id ?? null,
    });
  }

  _send(message) {
    this.socket.send(JSON.stringify(message));
  }

  _fail(error, id) {
    this._send({ type: 'error', message: error.message, ...(id === undefined ? {} : { id }) });
  }

  _receive(text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return this._fail(new Error('message is not valid JSON'));
    }
    // Messages are applied in arrival order; a search does not block the chain.
    this._lifecycle = this._lifecycle
      .then(() => this._apply(message))
      .catch((error) => this._fail(error, message?.id));
  }

  async _apply(message) {
    if (this.closed) return;
    switch (message?.type) {
      case 'select':
        return this._select(message.engine);
      case 'options':
        return this._requireEngine().setOptions(message.options ?? {});
      case 'newGame':
        return this._requireEngine().newGame();
      case 'stop':
        return this.engine?.alive ? this.engine.stop() : undefined;
      case 'analyse': {
        const request = validateRequest(message);
        const { id } = message;
        const engine = this._requireEngine();
        engine
          .analyse(request, (line) => this._send({ type: 'info', id, line }))
          .then((result) => {
            if (!result.cancelled) this._send({ type: 'bestmove', id, ...result });
          })
          .catch((error) => this._fail(error, id));
        return;
      }
      default:
        throw new Error('unknown message type');
    }
  }

  _requireEngine() {
    if (!this.engine?.alive) throw new Error('no engine is running');
    return this.engine;
  }

  async _select(id) {
    const entry = this.registry.get(id);
    if (!entry) throw new Error('unknown engine');
    const previous = this.engine;
    this.engine = null;
    await previous?.quit();

    const engine = new UciEngine(entry);
    await engine.start();
    if (this.closed) return engine.quit();
    engine.on('exit', (message) => this._send({ type: 'engineExit', message }));
    this.engine = engine;
    this.engineId = id;
    this._send({
      type: 'engine',
      id,
      name: engine.name || entry.name,
      author: engine.author,
      options: [...engine.options.values()],
    });
  }

  async dispose() {
    if (this.closed) return;
    this.closed = true;
    await this.engine?.quit();
  }
}
