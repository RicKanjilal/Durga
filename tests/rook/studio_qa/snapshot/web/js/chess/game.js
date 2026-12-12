// A game is a tree of positions: children[0] is the main line, the rest are
// variations. Exploring a different move never destroys what was there.

import { Position, START_FEN } from './position.js';

let nextId = 1;

function makeNode(position, parent, move, san, uci) {
  return {
    id: nextId++,
    position,
    parent,
    move,
    san,
    uci,
    ply: parent ? parent.ply + 1 : 0,
    children: [],
    comment: '',
    nags: [],
  };
}

export class Game {
  constructor(startFen = START_FEN) {
    const position = Position.fromFEN(startFen);
    this.startFen = position.toFEN();
    this.root = makeNode(position, null, null, null, null);
    this.current = this.root;
    this.headers = {
      Event: '?', Site: '?', Date: '????.??.??', Round: '?', White: '?', Black: '?', Result: '*',
    };
  }

  get position() {
    return this.current.position;
  }

  /** Play a legal move from the current node, reusing an identical child. */
  play(move) {
    const { position } = this.current;
    const uci = position.uci(move);
    let child = this.current.children.find((c) => c.uci === uci);
    if (!child) {
      child = makeNode(position.play(move), this.current, move, position.san(move), uci);
      this.current.children.push(child);
    }
    this.current = child;
    return child;
  }

  playSan(text) {
    const move = this.position.parseSan(text);
    return move ? this.play(move) : null;
  }

  playUci(text) {
    const move = this.position.parseUci(text);
    return move ? this.play(move) : null;
  }

  goTo(node) {
    this.current = node;
  }

  back() {
    if (!this.current.parent) return false;
    this.current = this.current.parent;
    return true;
  }

  forward() {
    if (!this.current.children.length) return false;
    this.current = this.current.children[0];
    return true;
  }

  toStart() {
    this.current = this.root;
  }

  toEnd() {
    while (this.forward());
  }

  /** Nodes from the root to `node`, root excluded. */
  pathTo(node = this.current) {
    const path = [];
    for (let n = node; n.parent; n = n.parent) path.push(n);
    return path.reverse();
  }

  /** Main-line nodes, root excluded. */
  mainLine() {
    const line = [];
    for (let n = this.root.children[0]; n; n = n.children[0]) line.push(n);
    return line;
  }

  /** Arguments for the UCI "position" command (keeps repetition history). */
  uciPosition(node = this.current) {
    return { fen: this.startFen, moves: this.pathTo(node).map((n) => n.uci) };
  }

  /** Why the game is over at `node`, or null. */
  status(node = this.current) {
    const pos = node.position;
    if (!pos.legalMoves().length) {
      if (!pos.inCheck()) return { result: '1/2-1/2', reason: 'Stalemate' };
      return { result: pos.turn === 'w' ? '0-1' : '1-0', reason: 'Checkmate' };
    }
    if (pos.insufficientMaterial()) return { result: '1/2-1/2', reason: 'Insufficient material' };
    if (pos.halfmove >= 100) return { result: '1/2-1/2', reason: 'Fifty-move rule' };
    const key = pos.repetitionKey();
    let seen = 0;
    for (let n = node; n; n = n.parent) {
      if (n.position.repetitionKey() === key) seen++;
      if (n.position.halfmove === 0) break;
    }
    return seen >= 3 ? { result: '1/2-1/2', reason: 'Threefold repetition' } : null;
  }

  /** Delete a node and everything after it. */
  remove(node) {
    if (!node.parent) return;
    const siblings = node.parent.children;
    siblings.splice(siblings.indexOf(node), 1);
    for (let n = this.current; n; n = n.parent) {
      if (n === node) {
        this.current = node.parent;
        break;
      }
    }
  }

  /** Make the line containing `node` the main line. */
  promote(node) {
    for (let n = node; n.parent; n = n.parent) {
      const siblings = n.parent.children;
      const i = siblings.indexOf(n);
      if (i > 0) siblings.unshift(...siblings.splice(i, 1));
    }
  }
}
