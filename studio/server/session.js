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
//   {type:"engineExit", code, detail} | {type:"error", message, code?, detail?, id?}
// code is "startup" | "unresponsive" | "crashed" | "moved".

import { UciEngine } from './uci-engine.js';
import { Position } from '../web/js/chess/position.js';

const MAX_MOVES = 2000;

/** Legal moves (UCI) in the position a validated request asks about. */
export function rootMoves({ fen, moves }) {
  let position = Position.fromFEN(fen);
  for (const text of moves) position = position.play(position.parseUci(text));
  return new Set(position.legalMoves().map((move) => position.uci(move)));
}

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
    const { message, code, detail } = error;
    this._send({ type: 'error', message, code, detail, id });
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
    // A dead engine has already been reported; later requests add nothing.
    if (message?.type !== 'select' && this.engine && !this.engine.alive) return;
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
        // A line that opens with an impossible move belongs to another
        // position (late output from a misbehaving engine): drop it.
        const legal = rootMoves(request);
        engine
          .analyse(request, (line) => {
            if (!line.pv?.length || legal.has(line.pv[0])) this._send({ type: 'info', id, line });
          })
          .then((result) => {
            if (!result.cancelled) this._send({ type: 'bestmove', id, ...result });
          })
          .catch((error) => engine.alive && this._fail(error, id));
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
    await this._release();
    // One process per configured engine: the newest window takes it over.
    // Claim it before waiting, so that two selects cannot both start one.
    const previous = this.registry.owners.get(id);
    this.registry.owners.set(id, this);
    this._takeover = previous?.surrender();
    await this._takeover;
    if (this.closed || this.registry.owners.get(id) !== this) {
      if (this.registry.owners.get(id) === this) this.registry.owners.delete(id);
      else if (!this.closed) this._send({ type: 'engineExit', code: 'moved' });
      return;
    }

    const engine = new UciEngine(entry);
    this.engine = engine;
    this.engineId = id;
    try {
      await engine.start();
    } catch (error) {
      if (this.engine !== engine) return; // taken over while starting
      await this._release();
      throw error;
    }
    if (this.closed || this.engine !== engine) return engine.quit();
    engine.on('exit', ({ code, detail }) => this._send({ type: 'engineExit', code, detail }));
    this._send({
      type: 'engine',
      id,
      name: engine.name || entry.name,
      author: engine.author,
      options: [...engine.options.values()],
    });
  }

  async _release() {
    const { engine, engineId } = this;
    this.engine = null;
    if (this.registry.owners.get(engineId) === this) this.registry.owners.delete(engineId);
    await engine?.quit();
  }

  /** Another window selected the same engine. */
  async surrender() {
    await this._takeover; // whoever we are displacing must be gone first
    if (!this.engine) return;
    this._send({ type: 'engineExit', code: 'moved' });
    await this._release();
  }

  async dispose() {
    if (this.closed) return;
    this.closed = true;
    await this._release();
  }
}
