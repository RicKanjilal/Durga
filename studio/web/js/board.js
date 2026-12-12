// Interactive board: click or drag, legal-move hints, promotion picker,
// arrows, verdict badge and keyboard navigation.

import { h, svg } from './dom.js';
import { squareName, colorOf } from './chess/position.js';

const PIECE_NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const pieceFile = (p) => `/design/pieces/${colorOf(p)}${p.toUpperCase()}.svg`;

export class Board {
  /** onMove(move) is called with a legal move chosen by the user. */
  constructor(element, onMove) {
    this.el = element;
    this.onMove = onMove;
    this.flipped = false;
    this.allow = null;
    this.position = null;
    this.selected = -1;
    this.focused = 12;
    this.lastMove = null;
    this.arrows = [];
    this.badge = null;
    this.squares = [];
    this._drag = null;
    this.layer = svg('svg', { class: 'arrows', viewBox: '0 0 8 8' });

    element.addEventListener('pointerdown', (e) => this._down(e));
    element.addEventListener('pointermove', (e) => this._move(e));
    element.addEventListener('pointerup', (e) => this._up(e));
    element.addEventListener('pointercancel', () => this._endDrag());
    element.addEventListener('keydown', (e) => this._key(e));
    // A mouse click must not give a square keyboard focus, or the arrow keys
    // would move the board cursor instead of stepping through the game.
    element.addEventListener('mousedown', (e) => !e.target.closest('.promo') && e.preventDefault());
    this._build();
  }

  _build() {
    this.el.replaceChildren();
    this.squares = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const sq = this.flipped ? row * 8 + (7 - col) : (7 - row) * 8 + col;
        const dark = (row + col) % 2 === 1;
        const cell = h('div', { class: dark ? 'sq dark' : 'sq', role: 'gridcell', 'data-sq': sq, tabindex: -1 });
        this.squares[sq] = cell;
        this.el.append(cell);
      }
    }
    this.el.append(this.layer);
  }

  setFlipped(flipped) {
    this.flipped = flipped;
    this._build();
    this.render();
  }

  /** Show a position. Selection, arrows and badge of the old one are dropped. */
  show(position, { lastMove = null, animate = false } = {}) {
    this.position = position;
    this.lastMove = lastMove;
    this.selected = -1;
    this.arrows = [];
    this.badge = null;
    this._closePromotion();
    this._endDrag();
    this.render();
    if (animate && lastMove) this._slide(lastMove);
  }

  setArrows(arrows) {
    this.arrows = arrows;
    this._drawArrows();
  }

  setBadge(badge) {
    this.badge = badge;
    this.render();
  }

  render() {
    const pos = this.position;
    if (!pos) return;
    const targets = this.selected < 0 ? [] : pos.movesFrom(this.selected);
    const checked = pos.inCheck() ? pos.kingSquare(pos.turn) : -1;
    for (let sq = 0; sq < 64; sq++) {
      const cell = this.squares[sq];
      const piece = pos.pieceAt(sq);
      const target = targets.find((m) => m.to === sq);
      cell.classList.toggle('sel', sq === this.selected);
      cell.classList.toggle('last', sq !== this.selected && (sq === this.lastMove?.from || sq === this.lastMove?.to));
      cell.classList.toggle('check', sq === checked);
      cell.classList.toggle('target', Boolean(target));
      cell.classList.toggle('capture', Boolean(target?.captured));
      cell.tabIndex = sq === this.focused ? 0 : -1;
      const what = piece ? `${colorOf(piece) === 'w' ? 'white' : 'black'} ${PIECE_NAMES[piece.toLowerCase()]}` : 'empty';
      cell.setAttribute('aria-label', `${squareName(sq)}, ${what}`);

      const children = [];
      if (piece) children.push(h('img', { src: pieceFile(piece), alt: '', draggable: 'false' }));
      const file = sq & 7;
      const rank = sq >> 3;
      if (file === (this.flipped ? 7 : 0)) children.push(h('span', { class: 'coord rank' }, String(rank + 1)));
      if (rank === (this.flipped ? 7 : 0)) children.push(h('span', { class: 'coord file' }, 'abcdefgh'[file]));
      if (this.badge?.square === sq) {
        children.push(h('span', { class: `badge bg-${this.badge.kind}`, title: this.badge.title }, this.badge.glyph));
      }
      cell.replaceChildren(...children);
    }
    this._drawArrows();
  }

  _centre(sq) {
    const file = sq & 7;
    const rank = sq >> 3;
    return this.flipped ? [7 - file + 0.5, rank + 0.5] : [file + 0.5, 7 - rank + 0.5];
  }

  _drawArrows() {
    this.layer.replaceChildren(
      ...this.arrows.map(({ from, to, color, width, opacity }) => {
        const [a, b] = this._centre(from);
        const [c, d] = this._centre(to);
        const angle = Math.atan2(d - b, c - a);
        const head = 0.42;
        const hw = width * 1.6;
        const ex = c - Math.cos(angle) * head;
        const ey = d - Math.sin(angle) * head;
        const sx = a + Math.cos(angle) * 0.28;
        const sy = b + Math.sin(angle) * 0.28;
        const px = -Math.sin(angle);
        const py = Math.cos(angle);
        const points = [
          [sx + (px * width) / 2, sy + (py * width) / 2],
          [ex + (px * width) / 2, ey + (py * width) / 2],
          [ex + px * hw, ey + py * hw],
          [c, d],
          [ex - px * hw, ey - py * hw],
          [ex - (px * width) / 2, ey - (py * width) / 2],
          [sx - (px * width) / 2, sy - (py * width) / 2],
        ];
        const path = svg('path', { d: `M${points.map((p) => p.join(' ')).join('L')}Z`, opacity });
        path.style.fill = `var(${color})`;
        return path;
      }),
    );
  }

  _slide({ from, to }) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const img = this.squares[to].querySelector('img');
    if (!img) return;
    const [a, b] = this._centre(from);
    const [c, d] = this._centre(to);
    const size = this.squares[to].clientWidth;
    img.animate(
      [{ transform: `translate(${(a - c) * size}px, ${(b - d) * size}px)` }, { transform: 'none' }],
      { duration: 120, easing: 'ease-out' },
    );
  }

  _squareAt(event) {
    const box = this.el.getBoundingClientRect();
    const col = Math.floor(((event.clientX - box.left) / box.width) * 8);
    const row = Math.floor(((event.clientY - box.top) / box.height) * 8);
    if (col < 0 || col > 7 || row < 0 || row > 7) return -1;
    return this.flipped ? row * 8 + (7 - col) : (7 - row) * 8 + col;
  }

  _isOwn(sq) {
    const piece = this.position?.pieceAt(sq);
    // allow: null = either side, 'w' or 'b' = only that side, 'none' = view only.
    return Boolean(piece) && colorOf(piece) === this.position.turn && (!this.allow || this.allow === this.position.turn);
  }

  _down(event) {
    if (event.button !== 0 || event.target.closest('.promo')) return;
    this._closePromotion();
    const sq = this._squareAt(event);
    if (sq < 0) return;
    if (this.el.contains(document.activeElement)) document.activeElement.blur();
    this.focused = sq;
    if (this.selected >= 0 && this._try(this.selected, sq)) return;
    const wasSelected = this.selected === sq;
    this.selected = this._isOwn(sq) ? sq : -1;
    this.render();
    if (this.selected < 0) return;
    this.el.setPointerCapture(event.pointerId);
    this._drag = { from: sq, x: event.clientX, y: event.clientY, ghost: null, wasSelected };
    event.preventDefault();
  }

  _move(event) {
    const drag = this._drag;
    if (!drag) return;
    if (!drag.ghost) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
      const img = this.squares[drag.from].querySelector('img');
      const size = this.squares[drag.from].clientWidth;
      drag.ghost = h('img', { class: 'ghost', src: img.src, alt: '' });
      drag.ghost.style.width = drag.ghost.style.height = `${size}px`;
      img.style.opacity = '0.25';
      document.body.append(drag.ghost);
    }
    drag.ghost.style.left = `${event.clientX - drag.ghost.offsetWidth / 2}px`;
    drag.ghost.style.top = `${event.clientY - drag.ghost.offsetHeight / 2}px`;
  }

  _up(event) {
    const drag = this._drag;
    if (!drag) return;
    const sq = this._squareAt(event);
    const dragged = Boolean(drag.ghost);
    this._endDrag();
    if (dragged) {
      // An illegal drop snaps back silently.
      if (sq < 0 || sq === drag.from || !this._try(drag.from, sq)) this.render();
    } else if (drag.wasSelected && sq === drag.from) {
      this.selected = -1;
      this.render();
    }
  }

  _endDrag() {
    this._drag?.ghost?.remove();
    if (this._drag?.ghost) {
      const img = this.squares[this._drag.from]?.querySelector('img');
      if (img) img.style.opacity = '';
    }
    this._drag = null;
  }

  /** Play from->to if legal; a promotion opens the picker first. */
  _try(from, to) {
    const moves = this.position.movesFrom(from).filter((m) => m.to === to);
    if (!moves.length) return false;
    this.selected = -1;
    if (moves.length === 1) this.onMove(moves[0]);
    else this._openPromotion(moves);
    return true;
  }

  _openPromotion(moves) {
    this.render();
    const to = moves[0].to;
    const [x, y] = this._centre(to);
    const white = this.position.turn === 'w';
    const picker = h(
      'div',
      { class: 'promo', role: 'dialog', 'aria-label': 'Choose a promotion piece' },
      ['q', 'r', 'b', 'n'].map((type) =>
        h(
          'button',
          {
            type: 'button',
            'aria-label': PIECE_NAMES[type],
            onclick: () => {
              this._closePromotion();
              this.onMove(moves.find((m) => m.promotion === type));
            },
          },
          h('img', { src: pieceFile(white ? type.toUpperCase() : type), alt: '' }),
        ),
      ),
    );
    picker.style.left = `${(x - 0.5) * 12.5}%`;
    if (y < 4) picker.style.top = '0';
    else picker.style.bottom = '0';
    picker.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this._closePromotion();
      e.stopPropagation();
    });
    this.el.append(picker);
    picker.querySelector('button').focus();
  }

  _closePromotion() {
    this.el.querySelector('.promo')?.remove();
  }

  _key(event) {
    const steps = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    if (steps[event.key]) {
      const [df, dr] = steps[event.key].map((v) => (this.flipped ? -v : v));
      const file = Math.max(0, Math.min(7, (this.focused & 7) + df));
      const rank = Math.max(0, Math.min(7, (this.focused >> 3) + dr));
      this.focused = rank * 8 + file;
      this.render();
      this.squares[this.focused].focus();
    } else if (event.key === 'Enter') {
      if (this.selected >= 0 && this._try(this.selected, this.focused)) return event.preventDefault();
      this.selected = this._isOwn(this.focused) ? this.focused : -1;
      this.render();
      this.squares[this.focused].focus();
    } else if (event.key === 'Escape') {
      this.selected = -1;
      this.render();
      document.activeElement.blur();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
}
