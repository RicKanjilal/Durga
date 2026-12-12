// PGN import/export with variations, comments and NAGs.

import { Game } from './game.js';
import { START_FEN } from './position.js';

export class PgnError extends Error {}

const SEVEN_TAGS = ['Event', 'Site', 'Date', 'Round', 'White', 'Black', 'Result'];
const RESULTS = new Set(['1-0', '0-1', '1/2-1/2', '*']);
const SUFFIX_NAG = { '!': 1, '?': 2, '!!': 3, '??': 4, '!?': 5, '?!': 6 };

function tokenize(text) {
  const tokens = [];
  const re =
    /\s+|\{([^}]*)\}|;([^\n]*)|^%[^\n]*|\[\s*([A-Za-z0-9_]+)\s+"((?:\\.|[^"\\])*)"\s*\]|(\()|(\))|\$(\d+)|(1 ?[-–] ?0(?![-\w])|0 ?[-–] ?1(?![-\w\/])|1\/2(?: ?[-–] ?1\/2)?|\*)|\d+\s*\.+|\.+|e\.p\.|([^\s{}()\[\];$.]+?(?=e\.p\.)|[^\s{}()\[\];$.]+)|(\{)[^}]*$|(.)/gmy;
  let m;
  while ((m = re.exec(text))) {
    const [, brace, semi, tag, value, open, close, nag, result, word, unclosed, bad] = m;
    if (brace !== undefined) tokens.push({ type: 'comment', text: brace.replace(/\s+/g, ' ').trim() });
    else if (semi !== undefined) tokens.push({ type: 'comment', text: semi.trim() });
    else if (tag !== undefined) tokens.push({ type: 'tag', tag, value: value.replace(/\\(["\\])/g, '$1') });
    else if (open) tokens.push({ type: 'open' });
    else if (close) tokens.push({ type: 'close' });
    else if (nag !== undefined) tokens.push({ type: 'nag', nag: Number(nag) });
    else if (result) {
      // Accept en dashes, spaces and a bare "1/2"; store the standard form.
      const plain = result.replace(/ /g, '').replace('\u2013', '-');
      tokens.push({ type: 'result', result: plain === '1/2' ? '1/2-1/2' : plain });
    }
    else if (word) tokens.push({ type: 'move', text: word });
    else if (unclosed) tokens.push({ type: 'error', message: 'A comment is opened with "{" but never closed' });
    else if (bad) tokens.push({ type: 'error', message: `Unexpected character "${bad}" in PGN` });
  }
  return tokens;
}

/** Split tokens into games: a result, or a tag after movetext, ends a game. */
function splitGames(tokens) {
  const games = [];
  let cur = null;
  let inMoves = false;
  let depth = 0;
  for (const token of tokens) {
    if (token.type === 'tag' && inMoves) cur = null;
    if (!cur) {
      cur = { tags: [], body: [] };
      games.push(cur);
      inMoves = false;
      depth = 0;
    }
    if (token.type === 'tag') {
      cur.tags.push(token);
      continue;
    }
    cur.body.push(token);
    inMoves = true;
    if (token.type === 'open') depth++;
    if (token.type === 'close') depth--;
    if (token.type === 'result' && depth <= 0) cur = null;
  }
  return games;
}

function buildGame({ tags, body }) {
  const headers = Object.fromEntries(tags.map((t) => [t.tag, t.value]));
  if (headers.Variant && !/^(standard|from position)$/i.test(headers.Variant)) {
    throw new PgnError(`Unsupported variant: ${headers.Variant}`);
  }
  const game = new Game(headers.FEN ?? START_FEN);
  Object.assign(game.headers, headers);

  const stack = [];
  let lineStart = false; // just opened a variation: comments belong to its first move
  let pendingComment = '';
  const addComment = (node, text) => {
    node.comment = node.comment ? `${node.comment} ${text}` : text;
  };

  for (const token of body) {
    switch (token.type) {
      case 'error': {
        const error = new PgnError(token.message);
        if (!stack.length && game.root.children.length) {
          game.toStart();
          error.partial = game;
        }
        throw error;
      }
      case 'move': {
        const suffix = /[!?]+$/.exec(token.text)?.[0];
        const san = suffix ? token.text.slice(0, -suffix.length) : token.text;
        if (!san) {
          if (SUFFIX_NAG[suffix]) game.current.nags.push(SUFFIX_NAG[suffix]);
          break;
        }
        const before = game.current;
        const node = game.playSan(san);
        if (!node) {
          const n = before.position.fullmove;
          const dots = before.position.turn === 'w' ? '.' : '...';
          const error = new PgnError(`Illegal or unreadable move ${n}${dots}${token.text}`);
          error.moveNumber = n;
          error.token = token.text;
          if (!stack.length) {
            // The moves up to here are still usable.
            game.toStart();
            error.partial = game;
          }
          throw error;
        }
        if (suffix && SUFFIX_NAG[suffix]) node.nags.push(SUFFIX_NAG[suffix]);
        if (pendingComment) {
          node.startComment = pendingComment;
          pendingComment = '';
        }
        lineStart = false;
        break;
      }
      case 'comment':
        if (!token.text) break;
        if (lineStart) pendingComment = pendingComment ? `${pendingComment} ${token.text}` : token.text;
        else addComment(game.current, token.text);
        break;
      case 'nag':
        if (game.current.parent) game.current.nags.push(token.nag);
        break;
      case 'open':
        if (!game.current.parent) throw new PgnError('Variation before any move');
        stack.push(game.current);
        game.current = game.current.parent;
        lineStart = true;
        break;
      case 'close':
        if (!stack.length) throw new PgnError('Unbalanced ")" in PGN');
        game.current = stack.pop();
        lineStart = false;
        pendingComment = '';
        break;
      case 'result':
        if (!stack.length) game.headers.Result = token.result;
        break;
    }
  }
  if (stack.length) throw new PgnError('Unclosed variation in PGN');
  game.toStart();
  return game;
}

/**
 * Parse PGN text into Game objects. A broken game does not abort the others:
 * it is reported in `errors`.
 */
export function parsePgnDatabase(text) {
  const clean = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const games = [];
  const errors = [];
  splitGames(tokenize(clean)).forEach((raw, index) => {
    try {
      games.push(buildGame(raw));
    } catch (error) {
      const { message, moveNumber, token, partial } = error;
      errors.push({ index, message, moveNumber, token, partial });
    }
  });
  return { games, errors };
}

/** Parse the first game; throws PgnError when there is none or it is broken. */
export function parsePgn(text) {
  const { games, errors } = parsePgnDatabase(text);
  if (errors.length && errors[0].index === 0) throw new PgnError(errors[0].message);
  if (!games.length || (!games[0].root.children.length && !/\[|\*/.test(text))) {
    throw new PgnError('No game found in PGN');
  }
  return games[0];
}

const escapeTag = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const comment = (text) => `{${text.replace(/[{}]/g, '')}}`;

function moveTokens(node, forceNumber, annotate) {
  const before = node.parent.position;
  const out = [];
  if (node.startComment) out.push(comment(node.startComment));
  if (before.turn === 'w') out.push(`${before.fullmove}.`);
  else if (forceNumber || node.startComment) out.push(`${before.fullmove}...`);
  out.push(node.san);
  const { nags, comment: text } = annotate(node);
  for (const nag of nags) out.push(`$${nag}`);
  if (text) out.push(comment(text));
  return out;
}

function lineTokens(start, out, annotate) {
  // Emit the line beginning at start.children[0], with sibling variations.
  let node = start;
  let forceNumber = true;
  while (node.children.length) {
    const [main, ...variations] = node.children;
    out.push(...moveTokens(main, forceNumber, annotate));
    forceNumber = Boolean(annotate(main).comment);
    for (const variation of variations) {
      out.push('(');
      out.push(...moveTokens(variation, true, annotate));
      lineTokens(variation, out, annotate);
      out.push(')');
      forceNumber = true;
    }
    node = main;
  }
}

/** annotate(node) may replace a move's NAGs and comment in the output. */
export function toPgn(game, annotate = (node) => node) {
  const headers = { ...game.headers };
  if (game.startFen !== START_FEN) {
    headers.SetUp = '1';
    headers.FEN = game.startFen;
  } else {
    delete headers.SetUp;
    delete headers.FEN;
  }
  const names = [...SEVEN_TAGS, ...Object.keys(headers).filter((k) => !SEVEN_TAGS.includes(k))];
  const tagLines = names.map((k) => `[${k} "${escapeTag(headers[k] ?? '?')}"]`);

  const tokens = [];
  if (game.root.comment) tokens.push(comment(game.root.comment));
  lineTokens(game.root, tokens, annotate);
  tokens.push(headers.Result || '*');

  // Wrap at 80 columns. Parentheses stick to their neighbour and comments may
  // break between words, but never inside a [%...] command.
  const words = [];
  let prefix = '';
  for (const token of tokens) {
    if (token === '(') prefix += token;
    else if (token === ')') words[words.length - 1] += token;
    else {
      const parts = token.startsWith('{') ? token.match(/\[%[^\]]*\]\}?|\{?\[%[^\]]*\]\}?|\S+/g) : [token];
      parts[0] = prefix + parts[0];
      prefix = '';
      words.push(...parts);
    }
  }
  const lines = [];
  let line = '';
  for (const word of words) {
    if (line && line.length + 1 + word.length > 79) {
      lines.push(line);
      line = word;
    } else line += (line ? ' ' : '') + word;
  }
  lines.push(line);
  return `${tagLines.join('\n')}\n\n${lines.join('\n')}\n`;
}

export { RESULTS };
