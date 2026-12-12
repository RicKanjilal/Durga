// One UCI engine process. Implements the client obligations of
// docs/UCI_CONTRACT.md §5: handshake with timeouts, never position/go during a
// search, superseded searches are discarded, crashes and hangs are reported.

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';

const HANDSHAKE_TIMEOUT = 5000;
const READY_TIMEOUT = 10000; // contract §6: Hash allocation may be slow
const STOP_TIMEOUT = 5000;
const QUIT_TIMEOUT = 1000;
const STDERR_LINES = 10;
// Bounded searches must end by themselves; these are the backstops.
const MOVETIME_SLACK = 5000;
const NODES_TIMEOUT = 120000;
const UCI_MOVE = /^([a-h][1-8][a-h][1-8][qrbn]?|0000)$/;
// Some engines (VX++ among them) lose a "stop" that arrives before their search
// thread is up, then hang. Hold it until the first scored line, or this long.
const START_GRACE = 150;

/** code: "startup" | "unresponsive" | "crashed" for process failures. */
export class EngineError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

const INFO_NUMBERS = new Set(['depth', 'seldepth', 'multipv', 'nodes', 'nps', 'hashfull', 'time']);

/** Parse an "info" line; null when it carries no scored variation. */
export function parseInfo(line) {
  const t = line.trim().split(/\s+/);
  if (t[0] !== 'info') return null;
  const info = { multipv: 1 };
  for (let i = 1; i < t.length; i++) {
    const key = t[i];
    if (key === 'string') break;
    if (INFO_NUMBERS.has(key)) info[key] = Number(t[++i]);
    else if (key === 'score') {
      const kind = t[++i];
      if (kind !== 'cp' && kind !== 'mate') return null;
      info.score = { [kind]: Number(t[++i]) };
      if (!Number.isFinite(info.score[kind])) return null;
      if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') info.score.bound = t[++i];
    } else if (key === 'pv') {
      const pv = t.slice(i + 1);
      const bad = pv.findIndex((move) => !UCI_MOVE.test(move));
      info.pv = bad < 0 ? pv : pv.slice(0, bad);
      break;
    }
  }
  for (const key of INFO_NUMBERS) if (key in info && !Number.isFinite(info[key])) delete info[key];
  info.multipv ??= 1;
  return info.score ? info : null;
}

/** Parse an "option name ... type ..." line. */
export function parseOption(line) {
  const m = /^option name (.+?) type (\w+)(.*)$/.exec(line.trim());
  if (!m) return null;
  const [, name, type, rest] = m;
  const option = { name, type };
  if (type === 'string') {
    // The value is free text and may itself contain "min", "max" or "var".
    const value = /^\s+default(?:\s+(.*))?$/.exec(rest)?.[1]?.trim() ?? '';
    option.default = value === '<empty>' ? '' : value;
    return option;
  }
  const parts = rest.split(/\s+(default|min|max|var)(?=\s|$)/);
  for (let i = 1; i < parts.length; i += 2) {
    const key = parts[i];
    const value = (parts[i + 1] ?? '').trim();
    if (key === 'var') (option.vars ??= []).push(value);
    else if (key === 'min' || key === 'max') option[key] = Number(value);
    else if (type === 'spin') option.default = Number(value);
    else if (type === 'check') option.default = value === 'true';
    else option.default = value;
  }
  return option;
}

/** Emits "exit" (EngineError) when the process dies unexpectedly. */
export class UciEngine extends EventEmitter {
  constructor({ path: binary, args = [] }) {
    super();
    this.binary = binary;
    this.args = args;
    this.name = '';
    this.author = '';
    this.options = new Map(); // lower-case name -> option
    this.alive = false;
    this._proc = null;
    this._listeners = new Set();
    this._queue = Promise.resolve();
    this._search = null;
    this._generation = 0;
    this._quitting = false;
    this._starting = false;
    this._failure = null; // why we killed it
    this._stderr = [];
  }

  /** Last diagnostic lines, for the crash report. */
  get stderrTail() {
    return this._stderr.join('\n');
  }

  async start() {
    const proc = spawn(this.binary, this.args, {
      cwd: path.dirname(this.binary),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this._proc = proc;
    this.alive = true;
    this._starting = true;
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const lines = chunk.split('\n').filter((l) => l.trim()).map((l) => l.slice(0, 300));
      this._stderr = [...this._stderr, ...lines].slice(-STDERR_LINES);
    });

    let pending = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        const clean = line.replace(/\r$/, '');
        for (const listener of [...this._listeners]) listener(clean);
      }
    });
    proc.stdin.on('error', () => {}); // surfaced through "exit"
    proc.on('error', (error) => this._died(`could not start engine: ${error.message}`));
    proc.on('exit', (code, signal) => this._died(`engine exited (${signal ?? `code ${code}`})`));

    const collect = (line) => {
      if (line.startsWith('id name ')) this.name = line.slice(8).trim();
      else if (line.startsWith('id author ')) this.author = line.slice(10).trim();
      else {
        const option = parseOption(line);
        if (option) this.options.set(option.name.toLowerCase(), option);
      }
    };
    this._listeners.add(collect);
    try {
      await this._ask('uci', 'uciok', HANDSHAKE_TIMEOUT);
      await this._ask('isready', 'readyok', READY_TIMEOUT);
    } catch (error) {
      this._kill();
      error.code = 'startup';
      error.detail = [error.message, this.stderrTail].filter(Boolean).join('\n');
      throw error;
    } finally {
      this._starting = false;
      this._listeners.delete(collect);
    }
  }

  _send(line) {
    if (!this.alive) throw new EngineError('engine is not running');
    this._proc.stdin.write(`${line}\n`);
  }

  /** Send a command and wait for a reply line; a timeout kills the engine. */
  _ask(command, reply, timeout) {
    return new Promise((resolve, reject) => {
      const finish = (error) => {
        clearTimeout(timer);
        this._listeners.delete(onLine);
        this.off('dead', onDead);
        if (error) reject(error);
        else resolve();
      };
      const onLine = (line) => line.trim() === reply && finish();
      const onDead = (error) => finish(new EngineError(error.message, error.code));
      const timer = setTimeout(() => {
        const message = `engine did not answer "${reply}" within ${timeout} ms`;
        finish(new EngineError(message, 'unresponsive'));
        this._kill(message);
      }, timeout);
      this._listeners.add(onLine);
      this.on('dead', onDead);
      try {
        this._send(command);
      } catch (error) {
        finish(error);
      }
    });
  }

  _died(message) {
    if (!this.alive) return;
    this.alive = false;
    const error = this._failure
      ? new EngineError(`${this._failure}; ${message}`, 'unresponsive')
      : new EngineError(message, 'crashed');
    error.detail = [error.message, this.stderrTail].filter(Boolean).join('\n');
    this._search?.fail(error);
    this._search = null;
    this.emit('dead', error);
    if (!this._quitting && !this._starting) this.emit('exit', error);
  }

  _kill(reason) {
    this._failure ??= reason ?? null;
    this._proc?.kill('SIGKILL');
  }

  /** Run engine operations strictly one after another. */
  _enqueue(operation) {
    const result = this._queue.then(operation);
    this._queue = result.catch(() => {});
    return result;
  }

  async _halt() {
    const search = this._search;
    if (!search) return;
    await search.started;
    if (this._search !== search) return; // finished by itself meanwhile
    this._send('stop');
    const timer = setTimeout(() => this._kill(`no "bestmove" within ${STOP_TIMEOUT} ms of "stop"`), STOP_TIMEOUT);
    try {
      await search.done.catch(() => {});
    } finally {
      clearTimeout(timer);
    }
  }

  /** Stop the current search; resolves once its bestmove has arrived. */
  stop() {
    this._generation++;
    return this._enqueue(() => this._halt());
  }

  setOptions(values) {
    this._generation++;
    return this._enqueue(async () => {
      await this._halt();
      for (const [name, value] of Object.entries(values)) this._setOption(name, value);
      await this._ask('isready', 'readyok', READY_TIMEOUT);
    });
  }

  _setOption(name, value) {
    const option = this.options.get(String(name).toLowerCase());
    if (!option) return; // engine does not have it
    if (option.type === 'button') {
      this._send(`setoption name ${option.name}`);
      return;
    }
    let text;
    if (option.type === 'spin') {
      let n = Math.round(Number(value));
      if (!Number.isFinite(n)) throw new EngineError(`${option.name} needs a number`);
      if (option.min !== undefined) n = Math.max(option.min, n);
      if (option.max !== undefined) n = Math.min(option.max, n);
      text = String(n);
    } else if (option.type === 'check') text = value ? 'true' : 'false';
    else {
      text = String(value);
      if (/[\r\n]/.test(text)) throw new EngineError('option values cannot contain newlines');
      if (option.type === 'combo' && option.vars && !option.vars.includes(text)) {
        throw new EngineError(`${option.name} has no value "${text}"`);
      }
    }
    this._send(`setoption name ${option.name} value ${text}`);
  }

  newGame() {
    this._generation++;
    return this._enqueue(async () => {
      await this._halt();
      this._send('ucinewgame');
      await this._ask('isready', 'readyok', READY_TIMEOUT);
    });
  }

  /**
   * Search a position. Inputs must already be validated. Resolves to
   * { bestmove, ponder } or { cancelled: true } if superseded before starting.
   * onInfo receives parsed info objects for this search only.
   */
  analyse({ fen, moves = [], limits = {} }, onInfo = () => {}) {
    const generation = ++this._generation;
    let settle;
    const outcome = new Promise((resolve, reject) => (settle = { resolve, reject }));

    this._enqueue(async () => {
      await this._halt();
      // Anything an engine prints after "bestmove" arrives before "readyok",
      // so it cannot be taken for output of the next search.
      if (generation === this._generation) await this._ask('isready', 'readyok', READY_TIMEOUT);
      if (generation !== this._generation) return settle.resolve({ cancelled: true });

      let finished;
      const done = new Promise((resolve, reject) => (finished = { resolve, reject }));
      done.then(settle.resolve, settle.reject);
      let begun;
      const started = new Promise((resolve) => (begun = resolve));
      const grace = setTimeout(begun, START_GRACE);
      done.finally(() => {
        clearTimeout(grace);
        begun();
      }).catch(() => {});
      const onLine = (line) => {
        if (line.startsWith('bestmove')) {
          const [, bestmove, , ponder] = line.trim().split(/\s+/);
          this._listeners.delete(onLine);
          this._search = null;
          finished.resolve({ bestmove, ponder: ponder ?? null });
        } else {
          const info = parseInfo(line);
          if (!info) return;
          begun(); // only a scored line proves the search is running
          onInfo(info);
        }
      };
      this._search = {
        done,
        started,
        fail: (error) => {
          this._listeners.delete(onLine);
          finished.reject(error);
        },
      };
      this._listeners.add(onLine);

      this._send(`position fen ${fen}${moves.length ? ` moves ${moves.join(' ')}` : ''}`);
      this._send(goCommand(limits));
      this.emit('go');

      const deadline = limits.movetime > 0 ? limits.movetime + MOVETIME_SLACK : limits.nodes > 0 ? NODES_TIMEOUT : 0;
      if (deadline) {
        const search = this._search;
        const overdue = setTimeout(() => {
          this._enqueue(async () => {
            if (this._search === search) await this._halt();
          }).catch(() => {});
        }, deadline);
        done.finally(() => clearTimeout(overdue)).catch(() => {});
      }
    }).catch((error) => settle.reject(error));

    return outcome;
  }

  async quit() {
    if (!this.alive) return;
    this._quitting = true;
    await this.stop().catch(() => {});
    if (!this.alive) return;
    const exited = new Promise((resolve) => this._proc.once('exit', resolve));
    try {
      this._send('quit');
    } catch {
      return;
    }
    const timer = setTimeout(() => this._kill(), QUIT_TIMEOUT);
    await exited;
    clearTimeout(timer);
  }
}

export function goCommand(limits) {
  const parts = ['go'];
  for (const key of ['depth', 'movetime', 'nodes']) {
    if (limits[key] > 0) parts.push(key, Math.floor(limits[key]));
  }
  if (parts.length === 1) parts.push('infinite');
  if (limits.searchmoves?.length) parts.push('searchmoves', ...limits.searchmoves);
  return parts.join(' ');
}
