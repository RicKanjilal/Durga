// Modal dialogs. Only one is open at a time.

import { h, $ } from './dom.js';

let restoreFocus = null;

export const dialogOpen = () => Boolean($('#overlay').firstChild);

export function closeDialog() {
  if (!dialogOpen()) return;
  $('#overlay').replaceChildren();
  restoreFocus?.focus?.();
}

export function openDialog(title, ...content) {
  closeDialog();
  restoreFocus = document.activeElement;
  const dialog = h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('h2', {}, title), ...content);
  const scrim = h('div', {
    class: 'scrim',
    onpointerdown: (e) => e.target === scrim && closeDialog(),
  }, dialog);
  // Keep Tab inside the dialog.
  dialog.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const items = [...dialog.querySelectorAll('button, input, select, textarea, summary')].filter(
      (el) => !el.disabled && el.offsetParent,
    );
    const edge = e.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement === edge) {
      e.preventDefault();
      (e.shiftKey ? items.at(-1) : items[0]).focus();
    }
  });
  $('#overlay').replaceChildren(scrim);
  (dialog.querySelector('textarea, input, select') ?? dialog.querySelector('button'))?.focus();
}

export const buttons = (...children) => h('div', { class: 'row' }, ...children);
export const cancelButton = (label = 'Cancel') => h('button', { class: 'btn', type: 'button', onclick: closeDialog }, label);

export function message(title, text) {
  openDialog(title, h('p', {}, text), buttons(cancelButton('Close')));
}

/** load(fen) throws with a reason when the FEN is invalid. */
export function fenDialog(current, load) {
  const input = h('input', { class: 'input', value: current, spellcheck: 'false', 'aria-label': 'FEN' });
  const error = h('p', { class: 'error', role: 'alert' });
  const copied = h('span', { class: 'help' });
  const submit = () => {
    try {
      load(input.value);
      closeDialog();
    } catch (e) {
      error.textContent = `That FEN isn't valid: ${e.message}`;
    }
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && submit());
  openDialog('FEN', input, error, buttons(
    copied,
    h('button', {
      class: 'btn',
      type: 'button',
      onclick: async () => {
        input.select();
        try {
          await navigator.clipboard.writeText(input.value);
          copied.textContent = 'Copied';
        } catch {
          copied.textContent = 'Press Ctrl+C to copy';
        }
      },
    }, 'Copy'),
    cancelButton(),
    h('button', { class: 'btn primary', type: 'button', onclick: submit }, 'Load'),
  ));
  input.select();
}

export function pgnDialog(load, pickFile) {
  const area = h('textarea', { class: 'input', placeholder: 'Paste PGN here', spellcheck: 'false', 'aria-label': 'PGN text' });
  openDialog('Open PGN', area, buttons(
    h('button', { class: 'btn', type: 'button', onclick: pickFile }, 'Choose file…'),
    cancelButton(),
    h('button', { class: 'btn primary', type: 'button', onclick: () => area.value.trim() && load(area.value) }, 'Load'),
  ));
}

export function gamePicker(games, skipped, choose) {
  openDialog(`${games.length} games`,
    h('ul', {}, games.map((game) => {
      const { White, Black, Result, Date, Event } = game.headers;
      return h('li', {}, h('button', { class: 'btn', type: 'button', onclick: () => choose(game) },
        `${White} – ${Black}  ${Result}  ${Event !== '?' ? Event : ''} ${Date.startsWith('?') ? '' : Date}`));
    })),
    skipped ? h('p', { class: 'error' }, `${skipped} game(s) could not be read and are not listed.`) : null,
    buttons(cancelButton()));
}

export function shortcutSheet() {
  const rows = [
    ['← →', 'Previous / next move'], ['Home End, ↑ ↓', 'First / last move'], ['Space', 'Start / stop analysis'],
    ['F', 'Flip board'], ['A', 'Show or hide arrows'], ['N P', 'Next / previous critical moment'],
    ['Ctrl+O', 'Open PGN'], ['Ctrl+S', 'Save PGN'], ['T', 'Light or dark theme'], ['?', 'This list'], ['Esc', 'Close'],
  ];
  openDialog('Keyboard shortcuts',
    h('dl', {}, rows.map(([key, text]) => [h('dt', {}, h('kbd', {}, key)), h('dd', {}, text)])),
    buttons(cancelButton('Close')));
}

const BOARDS = ['slate', 'walnut', 'moss', 'paper'];
const BASIC = new Set(['hash', 'threads', 'multipv', 'ponder', 'uci_chess960']);

/**
 * apply({engineId, options, stopMode, stopValue, board})
 * Renders whatever options the engine reports.
 */
export function settingsDialog({ engines, engineId, options, values, stopMode, stopValue, board }, apply) {
  const byName = new Map(options.map((o) => [o.name.toLowerCase(), o]));
  const edited = {};
  const field = (label, control, id) => {
    control.id = id;
    return h('div', { class: 'field' }, h('label', { for: id }, label), control);
  };

  const engineSelect = h('select', { class: 'input' },
    engines.map((e) => h('option', { value: e.id, selected: e.id === engineId }, e.name)));

  const control = (option) => {
    const value = values[option.name] ?? option.default;
    const set = (v) => (edited[option.name] = v);
    if (option.type === 'check') {
      return h('input', { type: 'checkbox', checked: Boolean(value), onchange: (e) => set(e.target.checked) });
    }
    if (option.type === 'combo') {
      return h('select', { class: 'input', onchange: (e) => set(e.target.value) },
        (option.vars ?? []).map((v) => h('option', { value: v, selected: v === value }, v)));
    }
    if (option.type === 'button') {
      return h('button', { class: 'btn', type: 'button', onclick: () => set(true) }, option.name);
    }
    return h('input', {
      class: 'input',
      type: option.type === 'spin' ? 'number' : 'text',
      min: option.min,
      max: option.max,
      value: value ?? '',
      onchange: (e) => set(e.target.value),
    });
  };

  const basic = [['Threads', 'threads'], ['Hash (MB)', 'hash'], ['Lines (MultiPV)', 'multipv']].map(([label, key]) => {
    const option = byName.get(key);
    const input = option
      ? control(option)
      : h('input', { class: 'input', disabled: true, value: '–', title: 'This engine does not have this option' });
    return field(label, input, `set-${key}`);
  });
  const advanced = options.filter((o) => !BASIC.has(o.name.toLowerCase()));

  let chosenBoard = board;
  const swatches = BOARDS.map((name) => h('button', {
    class: 'swatch', type: 'button', role: 'radio', 'data-board': name, 'aria-label': name, title: name,
    'aria-checked': String(name === board),
    onclick: (e) => {
      chosenBoard = name;
      for (const s of swatches) s.setAttribute('aria-checked', String(s === e.currentTarget));
    },
  }));

  const amount = h('input', { class: 'input', type: 'number', min: 1, value: stopValue });
  const amountRow = field('', amount, 'set-amount');
  const mode = h('select', { class: 'input' },
    [['never', 'Never (until I stop it)'], ['time', 'After a set time'], ['depth', 'At a set depth']].map(
      ([v, label]) => h('option', { value: v, selected: v === stopMode }, label)));
  const syncAmount = () => {
    amountRow.hidden = mode.value === 'never';
    amountRow.querySelector('label').textContent = mode.value === 'depth' ? 'Depth' : 'Seconds';
  };
  mode.addEventListener('change', () => {
    amount.value = mode.value === 'depth' ? 20 : 10;
    syncAmount();
  });

  openDialog('Settings',
    field('Engine', engineSelect, 'set-engine'),
    ...basic,
    field('Stop analysis', mode, 'set-stop'),
    amountRow,
    h('div', { class: 'field' }, h('label', {}, 'Board'), h('div', { style: 'display:flex;gap:8px', role: 'radiogroup' }, swatches)),
    advanced.length
      ? h('details', {}, h('summary', {}, 'Advanced'), advanced.map((o, i) => field(o.name, control(o), `adv-${i}`)))
      : null,
    buttons(cancelButton(), h('button', {
      class: 'btn primary',
      type: 'button',
      onclick: () => {
        closeDialog();
        apply({
          engineId: engineSelect.value,
          // Option edits belong to the engine that was shown.
          options: engineSelect.value === engineId ? edited : {},
          stopMode: mode.value,
          stopValue: Math.max(1, Number(amount.value) || 1),
          board: chosenBoard,
        });
      },
    }, 'Apply')),
  );
  syncAmount();
}
