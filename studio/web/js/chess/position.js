// Standard-chess rules for Durga Studio: FEN, legal move generation, SAN.
// Zero dependencies; shared by the browser UI, the server and the tests.
// Squares are 0..63 with a1 = 0, h8 = 63. Pieces are FEN letters or null.
// Positions are immutable: play() returns a new Position.

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const FILES = 'abcdefgh';

export const fileOf = (sq) => sq & 7;
export const rankOf = (sq) => sq >> 3;
export const squareName = (sq) => FILES[sq & 7] + ((sq >> 3) + 1);
export function parseSquare(name) {
  if (!/^[a-h][1-8]$/.test(name)) return -1;
  return (name.charCodeAt(1) - 49) * 8 + (name.charCodeAt(0) - 97);
}
export const colorOf = (piece) => (piece === piece.toUpperCase() ? 'w' : 'b');

// Precomputed target squares per origin.
function leaperTable(deltas) {
  return Array.from({ length: 64 }, (_, sq) => {
    const out = [];
    for (const [df, dr] of deltas) {
      const f = (sq & 7) + df;
      const r = (sq >> 3) + dr;
      if (f >= 0 && f < 8 && r >= 0 && r < 8) out.push(r * 8 + f);
    }
    return out;
  });
}
function rayTable(directions) {
  return Array.from({ length: 64 }, (_, sq) =>
    directions.map(([df, dr]) => {
      const ray = [];
      let f = (sq & 7) + df;
      let r = (sq >> 3) + dr;
      while (f >= 0 && f < 8 && r >= 0 && r < 8) {
        ray.push(r * 8 + f);
        f += df;
        r += dr;
      }
      return ray;
    }),
  );
}
const KNIGHT = leaperTable([[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]]);
const KING = leaperTable([[0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1]]);
const ORTHOGONAL = rayTable([[1, 0], [-1, 0], [0, 1], [0, -1]]);
const DIAGONAL = rayTable([[1, 1], [1, -1], [-1, 1], [-1, -1]]);
// Squares from which a pawn of the given colour attacks sq.
const PAWN_ATTACKERS = { w: leaperTable([[-1, -1], [1, -1]]), b: leaperTable([[-1, 1], [1, 1]]) };

function attacked(board, sq, by) {
  const white = by === 'w';
  const pawn = white ? 'P' : 'p';
  for (const s of PAWN_ATTACKERS[by][sq]) if (board[s] === pawn) return true;
  const knight = white ? 'N' : 'n';
  for (const s of KNIGHT[sq]) if (board[s] === knight) return true;
  const king = white ? 'K' : 'k';
  for (const s of KING[sq]) if (board[s] === king) return true;
  const rook = white ? 'R' : 'r';
  const bishop = white ? 'B' : 'b';
  const queen = white ? 'Q' : 'q';
  for (const ray of ORTHOGONAL[sq]) {
    for (const s of ray) {
      const p = board[s];
      if (!p) continue;
      if (p === rook || p === queen) return true;
      break;
    }
  }
  for (const ray of DIAGONAL[sq]) {
    for (const s of ray) {
      const p = board[s];
      if (!p) continue;
      if (p === bishop || p === queen) return true;
      break;
    }
  }
  return false;
}

// Rights lost when a piece leaves or lands on one of these squares.
const RIGHTS_BY_SQUARE = { 0: 'Q', 4: 'KQ', 7: 'K', 56: 'q', 60: 'kq', 63: 'k' };

export class FenError extends Error {}

export class Position {
  constructor(board, turn, castling, ep, halfmove, fullmove) {
    this.board = board;
    this.turn = turn;
    this.castling = castling; // subset of "KQkq", possibly empty
    this.ep = ep; // en-passant target square or -1
    this.halfmove = halfmove;
    this.fullmove = fullmove;
    this._legal = null;
  }

  static start() {
    return Position.fromFEN(START_FEN);
  }

  static fromFEN(fen) {
    const parts = String(fen).trim().split(/\s+/);
    if (parts.length < 4 && parts.length !== 2 && parts.length !== 1) {
      throw new FenError('FEN needs a placement, side to move, castling and en-passant field');
    }
    const [placement, turn = 'w', castlingField = '-', epField = '-', half = '0', full = '1'] = parts;
    if (parts.length > 6) throw new FenError('FEN has too many fields');

    const ranks = placement.split('/');
    if (ranks.length !== 8) throw new FenError('FEN placement must have 8 ranks');
    const board = new Array(64).fill(null);
    for (let i = 0; i < 8; i++) {
      const rank = 7 - i;
      let file = 0;
      for (const c of ranks[i]) {
        if (c >= '1' && c <= '8') file += Number(c);
        else if ('PNBRQKpnbrqk'.includes(c)) {
          if (file < 8) board[rank * 8 + file] = c;
          file++;
        } else throw new FenError(`Unknown piece "${c}" in FEN`);
      }
      if (file !== 8) throw new FenError(`Rank ${rank + 1} does not have 8 squares`);
    }
    if (turn !== 'w' && turn !== 'b') throw new FenError('Side to move must be "w" or "b"');

    for (const color of ['w', 'b']) {
      const own = board.filter((p) => p && colorOf(p) === color);
      const count = (t) => own.filter((p) => p.toLowerCase() === t).length;
      const name = color === 'w' ? 'White' : 'Black';
      if (count('k') !== 1) throw new FenError(`${name} must have exactly one king`);
      if (count('p') > 8) throw new FenError(`${name} has more than 8 pawns`);
      if (own.length > 16) throw new FenError(`${name} has more than 16 pieces`);
    }
    for (let f = 0; f < 8; f++) {
      for (const sq of [f, 56 + f]) {
        if (board[sq] === 'P' || board[sq] === 'p') throw new FenError('Pawns cannot stand on rank 1 or 8');
      }
    }

    // Keep only castling rights the placement can actually support.
    if (castlingField !== '-' && !/^[KQkq]+$/.test(castlingField)) {
      throw new FenError('Bad castling field');
    }
    const supports = {
      K: board[4] === 'K' && board[7] === 'R',
      Q: board[4] === 'K' && board[0] === 'R',
      k: board[60] === 'k' && board[63] === 'r',
      q: board[60] === 'k' && board[56] === 'r',
    };
    const castling = [...'KQkq'].filter((c) => castlingField.includes(c) && supports[c]).join('');

    let ep = -1;
    if (epField !== '-') {
      const sq = parseSquare(epField);
      if (sq < 0) throw new FenError('Bad en-passant square');
      const rank = turn === 'w' ? 5 : 2;
      const pawnSq = turn === 'w' ? sq - 8 : sq + 8;
      const fromSq = turn === 'w' ? sq + 8 : sq - 8;
      if (rankOf(sq) === rank && board[pawnSq] === (turn === 'w' ? 'p' : 'P') && !board[sq] && !board[fromSq]) {
        ep = sq;
      }
    }

    if (!/^\d+$/.test(half) || !/^\d+$/.test(full)) throw new FenError('Move counters must be numbers');
    const pos = new Position(board, turn, castling, ep, Number(half), Math.max(1, Number(full)));
    const other = turn === 'w' ? 'b' : 'w';
    if (attacked(board, pos.kingSquare(other), turn)) {
      throw new FenError('Illegal position: the side not to move is in check');
    }
    return pos;
  }

  toFEN() {
    let placement = '';
    for (let rank = 7; rank >= 0; rank--) {
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const p = this.board[rank * 8 + file];
        if (!p) {
          empty++;
          continue;
        }
        if (empty) placement += empty;
        empty = 0;
        placement += p;
      }
      if (empty) placement += empty;
      if (rank) placement += '/';
    }
    const ep = this.ep < 0 ? '-' : squareName(this.ep);
    return `${placement} ${this.turn} ${this.castling || '-'} ${ep} ${this.halfmove} ${this.fullmove}`;
  }

  pieceAt(sq) {
    return this.board[sq];
  }

  kingSquare(color) {
    return this.board.indexOf(color === 'w' ? 'K' : 'k');
  }

  inCheck() {
    return attacked(this.board, this.kingSquare(this.turn), this.turn === 'w' ? 'b' : 'w');
  }

  _pseudoMoves() {
    const { board, turn } = this;
    const white = turn === 'w';
    const moves = [];
    const add = (from, to, extra) =>
      moves.push({ from, to, piece: board[from], captured: board[to], promotion: null, flag: null, ...extra });
    const own = (p) => p && (p === p.toUpperCase()) === white;

    for (let from = 0; from < 64; from++) {
      const piece = board[from];
      if (!own(piece)) continue;
      const type = piece.toLowerCase();
      if (type === 'p') {
        const up = white ? 8 : -8;
        const lastRank = white ? 7 : 0;
        const addPawn = (to, extra) => {
          if (rankOf(to) === lastRank) {
            for (const promotion of ['q', 'r', 'b', 'n']) add(from, to, { ...extra, promotion });
          } else add(from, to, extra);
        };
        const one = from + up;
        if (!board[one]) {
          addPawn(one);
          if (rankOf(from) === (white ? 1 : 6) && !board[one + up]) add(from, one + up, { flag: 'double' });
        }
        // Squares a pawn attacks = where an enemy pawn would attack it from.
        for (const to of PAWN_ATTACKERS[white ? 'b' : 'w'][from]) {
          if (board[to] && !own(board[to])) addPawn(to);
          else if (to === this.ep) add(from, to, { flag: 'ep', captured: white ? 'p' : 'P' });
        }
        continue;
      }
      if (type === 'n' || type === 'k') {
        for (const to of (type === 'n' ? KNIGHT : KING)[from]) {
          if (!own(board[to])) add(from, to);
        }
      }
      const rays = [];
      if (type === 'r' || type === 'q') rays.push(...ORTHOGONAL[from]);
      if (type === 'b' || type === 'q') rays.push(...DIAGONAL[from]);
      for (const ray of rays) {
        for (const to of ray) {
          if (own(board[to])) break;
          add(from, to);
          if (board[to]) break;
        }
      }
      if (type === 'k') {
        const home = white ? 4 : 60;
        const enemy = white ? 'b' : 'w';
        if (from !== home || attacked(board, home, enemy)) continue;
        const short = white ? 'K' : 'k';
        const long = white ? 'Q' : 'q';
        if (this.castling.includes(short) && !board[home + 1] && !board[home + 2] && !attacked(board, home + 1, enemy)) {
          add(from, home + 2, { flag: 'castleK' });
        }
        if (this.castling.includes(long) && !board[home - 1] && !board[home - 2] && !board[home - 3] && !attacked(board, home - 1, enemy)) {
          add(from, home - 2, { flag: 'castleQ' });
        }
      }
    }
    return moves;
  }

  _boardAfter(move) {
    const board = this.board.slice();
    const { from, to, flag, promotion } = move;
    let piece = board[from];
    board[from] = null;
    if (promotion) piece = this.turn === 'w' ? promotion.toUpperCase() : promotion;
    board[to] = piece;
    if (flag === 'ep') board[this.turn === 'w' ? to - 8 : to + 8] = null;
    else if (flag === 'castleK') {
      board[from + 1] = board[from + 3];
      board[from + 3] = null;
    } else if (flag === 'castleQ') {
      board[from - 1] = board[from - 4];
      board[from - 4] = null;
    }
    return board;
  }

  legalMoves() {
    if (this._legal) return this._legal;
    const enemy = this.turn === 'w' ? 'b' : 'w';
    const king = this.turn === 'w' ? 'K' : 'k';
    const kingSq = this.kingSquare(this.turn);
    this._legal = this._pseudoMoves().filter((m) => {
      const board = this._boardAfter(m);
      return !attacked(board, m.piece === king ? m.to : kingSq, enemy);
    });
    return this._legal;
  }

  movesFrom(sq) {
    return this.legalMoves().filter((m) => m.from === sq);
  }

  /** Apply a move taken from legalMoves(). */
  play(move) {
    const board = this._boardAfter(move);
    let castling = this.castling;
    for (const sq of [move.from, move.to]) {
      for (const right of RIGHTS_BY_SQUARE[sq] ?? '') castling = castling.replace(right, '');
    }
    const resets = move.piece.toLowerCase() === 'p' || move.captured;
    return new Position(
      board,
      this.turn === 'w' ? 'b' : 'w',
      castling,
      move.flag === 'double' ? (move.from + move.to) / 2 : -1,
      resets ? 0 : this.halfmove + 1,
      this.fullmove + (this.turn === 'b' ? 1 : 0),
    );
  }

  uci(move) {
    return squareName(move.from) + squareName(move.to) + (move.promotion ?? '');
  }

  /** Legal move matching a UCI string, or null. */
  parseUci(text) {
    return this.legalMoves().find((m) => this.uci(m) === text) ?? null;
  }

  san(move) {
    let text;
    if (move.flag === 'castleK') text = 'O-O';
    else if (move.flag === 'castleQ') text = 'O-O-O';
    else {
      const type = move.piece.toUpperCase();
      const capture = move.captured ? 'x' : '';
      if (type === 'P') {
        text = (capture ? FILES[fileOf(move.from)] + 'x' : '') + squareName(move.to);
        if (move.promotion) text += '=' + move.promotion.toUpperCase();
      } else {
        const rivals = this.legalMoves().filter(
          (m) => m.piece === move.piece && m.to === move.to && m.from !== move.from,
        );
        let from = '';
        if (rivals.length) {
          if (!rivals.some((m) => fileOf(m.from) === fileOf(move.from))) from = FILES[fileOf(move.from)];
          else if (!rivals.some((m) => rankOf(m.from) === rankOf(move.from))) from = String(rankOf(move.from) + 1);
          else from = squareName(move.from);
        }
        text = type + from + capture + squareName(move.to);
      }
    }
    const next = this.play(move);
    if (next.inCheck()) text += next.legalMoves().length ? '+' : '#';
    return text;
  }

  /** Legal move matching a SAN string (lenient about suffixes), or null. */
  parseSan(text) {
    const s = String(text).replace(/[+#!?]+$/g, '').replace(/0/g, 'O').replace(/e\.p\.$/, '');
    const legal = this.legalMoves();
    if (s === 'O-O' || s === 'O-O-O') {
      const flag = s === 'O-O' ? 'castleK' : 'castleQ';
      return legal.find((m) => m.flag === flag) ?? null;
    }
    const match = /^([KQRBN])?([a-h])?([1-8])?[x:-]?([a-h][1-8])(?:=?([QRBNqrbn]))?$/.exec(s);
    if (!match) return null;
    const [, type = 'P', file, rank, target, promo] = match;
    const to = parseSquare(target);
    const found = legal.filter(
      (m) =>
        m.to === to &&
        m.piece.toUpperCase() === type &&
        (!file || FILES[fileOf(m.from)] === file) &&
        (!rank || rankOf(m.from) + 1 === Number(rank)) &&
        (m.promotion ?? '') === (promo ?? '').toLowerCase(),
    );
    // A pawn move without a file letter is never a capture.
    const moves = type === 'P' && !file ? found.filter((m) => fileOf(m.from) === fileOf(m.to)) : found;
    return moves.length === 1 ? moves[0] : null;
  }

  insufficientMaterial() {
    const minor = [];
    for (let sq = 0; sq < 64; sq++) {
      const p = this.board[sq];
      if (!p || p === 'K' || p === 'k') continue;
      const t = p.toLowerCase();
      if (t !== 'b' && t !== 'n') return false;
      minor.push({ t, shade: (fileOf(sq) + rankOf(sq)) & 1 });
    }
    if (minor.length <= 1) return true;
    return minor.every((m) => m.t === 'b' && m.shade === minor[0].shade);
  }

  /** Identity for repetition detection: en passant counts only if capturable. */
  repetitionKey() {
    const [placement, turn, castling] = this.toFEN().split(' ');
    const ep = this.ep >= 0 && this.legalMoves().some((m) => m.flag === 'ep') ? squareName(this.ep) : '-';
    return `${placement} ${turn} ${castling} ${ep}`;
  }

  perft(depth) {
    if (depth === 0) return 1;
    const moves = this.legalMoves();
    if (depth === 1) return moves.length;
    let nodes = 0;
    for (const m of moves) nodes += this.play(m).perft(depth - 1);
    return nodes;
  }
}
