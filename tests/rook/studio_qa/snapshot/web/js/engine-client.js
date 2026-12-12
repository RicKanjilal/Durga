// Browser side of the protocol described in server/session.js.

export class EngineClient {
  /** handlers: onEngines, onEngine, onError, onExit, onDisconnect */
  constructor(handlers) {
    this.handlers = handlers;
    this.socket = null;
    this._nextId = 1;
    this._search = null;
  }

  connect() {
    const socket = new WebSocket(`ws://${location.host}/ws`);
    this.socket = socket;
    socket.onmessage = (event) => this._receive(JSON.parse(event.data));
    socket.onclose = () => {
      this._settle({ cancelled: true });
      this.handlers.onDisconnect();
    };
  }

  _send(message) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  _settle(result, error) {
    const search = this._search;
    this._search = null;
    if (error) search?.reject(error);
    else search?.resolve(result);
  }

  _receive(message) {
    const current = this._search && message.id === this._search.id;
    switch (message.type) {
      case 'engines':
        return this.handlers.onEngines(message);
      case 'engine':
        return this.handlers.onEngine(message);
      case 'info':
        if (current) this._search.onInfo(message.line);
        return;
      case 'bestmove':
        if (current) this._settle({ bestmove: message.bestmove, ponder: message.ponder });
        return;
      case 'engineExit':
        this._settle({ cancelled: true });
        return this.handlers.onExit(message);
      case 'error': {
        const error = Object.assign(new Error(message.message), { code: message.code, detail: message.detail });
        if (current) return this._settle(null, error);
        if (message.id === undefined) return this.handlers.onError(error);
      }
    }
  }

  select(engine) {
    this._settle({ cancelled: true });
    this._send({ type: 'select', engine });
  }

  setOptions(options) {
    this._settle({ cancelled: true });
    this._send({ type: 'options', options });
  }

  newGame() {
    this._settle({ cancelled: true });
    this._send({ type: 'newGame' });
  }

  /** Starting a search supersedes the previous one, which resolves as cancelled. */
  analyse({ fen, moves }, limits, onInfo) {
    this._settle({ cancelled: true });
    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      this._search = { id, onInfo, resolve, reject };
      this._send({ type: 'analyse', id, fen, moves, limits });
    });
  }

  /** Ask for bestmove now; the pending analyse() still resolves with it. */
  stop() {
    this._send({ type: 'stop' });
  }

  /** Stop and discard the pending result. */
  cancel() {
    this._settle({ cancelled: true });
    this.stop();
  }
}
