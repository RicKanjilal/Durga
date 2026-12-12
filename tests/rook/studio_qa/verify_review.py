"""Independent recomputation of Studio review verdicts (DESIGN.md §5) from the engine traffic log.
usage: verify_review.py <review_json> <game> <pgnfile> <mode: hostile|spy> [spylog]"""
import sys, json, math, re, io
import chess, chess.pgn

def wp(s):
    if 'mate' in s:
        return 100.0 if s['winner'] == 'w' else 0.0
    cp = max(-1000, min(1000, s['cp']))
    return 100 / (1 + math.exp(-0.00368208 * cp))

def label(loss):
    return 'blunder' if loss >= 15 else 'mistake' if loss >= 10 else 'inacc' if loss >= 5 else None

def white(score, turn):
    kind, v = score
    sign = 1 if turn == chess.WHITE else -1
    if kind == 'mate':
        if v == 0:
            return {'mate': 0, 'winner': 'b' if turn == chess.WHITE else 'w'}
        return {'mate': sign * v, 'winner': 'w' if sign * v > 0 else 'b'}
    return {'cp': sign * v}

def searches_from_log(text, spy):
    """Yield (score_of_last_multipv1_line_matching_bestmove_or_last_exact, bestmove) per go."""
    out = []
    cur = None
    for line in text.splitlines():
        m = re.match(r'^\d+\s+\d+ ([<>#]) (.*)$', line)
        if not m:
            continue
        d, body = m.groups()
        if d == '>' and body.startswith('go'):
            cur = {'exact': None, 'last': None, 'go': body}
        elif d == '<' and cur is not None:
            if body.startswith('info') and ' score ' in body and ' pv ' in body:
                t = body.split()
                mpv = int(t[t.index('multipv') + 1]) if 'multipv' in t else 1
                if mpv != 1:
                    continue
                i = t.index('score')
                sc = (t[i + 1], int(t[i + 2]))
                bound = t[i + 3] in ('lowerbound', 'upperbound')
                pv = t[t.index('pv') + 1:]
                info = (sc, pv)
                cur['last'] = info
                if not bound:
                    cur['exact'] = info
            elif body.startswith('bestmove'):
                bm = body.split()[1]
                ex, la = cur['exact'], cur['last']
                if ex and ex[1][0] == bm: ch = ex
                elif la and la[1][0] == bm: ch = la
                else: ch = ex or la
                if ' nodes ' in cur['go'] + ' ' or 'movetime' in cur['go']: out.append((ch[0] if ch else None, bm))
                cur = None
    return out

def terminal(board, is_last):
    if not any(board.legal_moves) or is_last:
        if board.is_checkmate():
            return {'mate': 0, 'winner': 'b' if board.turn == chess.WHITE else 'w'}
        if board.is_stalemate() or board.is_insufficient_material() or board.halfmove_clock >= 100 or board.is_repetition(3):
            return {'cp': 0}
    return None

def main():
    rj, gname, pgnfile, mode = sys.argv[1:5]
    data = json.load(open(rj))[gname]
    log = open(sys.argv[5]).read() if len(sys.argv) > 5 else data['log']
    game = chess.pgn.read_game(open(pgnfile))
    nodes = [game] + list(game.mainline())
    searches = searches_from_log(log, mode == 'spy')
    evals = []
    k = 0
    for i, n in enumerate(nodes):
        b = n.board()
        t = terminal(b, i == len(nodes) - 1)
        if t is not None:
            evals.append((t, None)); continue
        sc, bm = searches[k]; k += 1
        evals.append((white(sc, b.turn), bm))
    expected = []
    accs = {}
    for i in range(1, len(nodes)):
        parent = nodes[i - 1].board()
        mover = 'w' if parent.turn == chess.WHITE else 'b'
        f = (lambda s: wp(s)) if mover == 'w' else (lambda s: 100 - wp(s))
        loss = max(0.0, f(evals[i - 1][0]) - f(evals[i][0]))
        played = nodes[i].move.uci()
        is_best = evals[i - 1][1] == played
        forced = parent.legal_moves.count() == 1
        lab = None if (is_best or forced) else label(loss)
        expected.append((nodes[i].san(), lab, round(loss, 2), evals[i][0]))
        acc = max(0, min(100, 103.1668 * math.exp(-0.04354 * (0 if (is_best or forced) else loss)) - 3.1669))
        accs.setdefault(mover, []).append(acc)
    ui = [(m['text'], (m['glyph'] or '').replace('g-', '') or None) for m in data['moves']]
    mism = []
    for (san, lab, loss, ev), (text, g) in zip(expected, ui):
        if lab != g:
            mism.append(f'{san}: expected {lab} (loss {loss}) UI {g} [{text}]')
    print('  accuracy W/B:', {k: round(sum(v)/len(v)) for k, v in accs.items()}, 'UI summary:', data.get('summary', [])[4:6])
    print(f'{gname}: {len(expected)} moves, {len(searches)} searches used {k}; UI moves {len(ui)}; label mismatches: {len(mism)}')
    for m in mism[:10]: print('  ', m)
    # Saved PGN
    saved = data.get('saved', {}).get('text')
    if saved:
        sg = chess.pgn.read_game(io.StringIO(saved))
        errs = list(sg.errors) if hasattr(sg, 'errors') else []
        nag = {'inacc': 6, 'mistake': 2, 'blunder': 4}
        bad = []
        for (san, lab, loss, ev), node in zip(expected, sg.mainline()):
            want_nag = {nag[lab]} if lab else set()
            have = set(n for n in node.nags if 1 <= n <= 6)
            if have != want_nag: bad.append(f'{san}: nags {node.nags} want {want_nag}')
            ce = node.eval()
            if 'mate' in ev and ev['mate'] == 0:
                if ce is not None: bad.append(f'{san}: eval tag present at mate 0: {node.comment!r}')
            elif ce is None:
                bad.append(f'{san}: no [%eval] in {node.comment!r}')
            else:
                w = ce.white()
                if 'mate' in ev:
                    if w.mate() != ev['mate']: bad.append(f'{san}: eval {w} want mate {ev["mate"]}')
                elif w.score() != ev['cp']:
                    bad.append(f'{san}: eval {w} want cp {ev["cp"]}')
        print(f'  saved PGN: parse errors {errs}; moves {len(list(sg.mainline()))}; headers {dict(sg.headers)}; annotation mismatches {len(bad)}')
        for b in bad[:8]: print('    ', b)
    # graph
    g = data.get('graph')
    if g:
        pts = [tuple(map(float, p.split())) for p in g[1:].replace('Z', '').split('L')]
        ys = [p[1] for p in pts[1:-1]]
        want = [112 - wp(e[0]) / 100 * 112 for e in evals]
        gm = [(i, round(a, 2), round(b, 2)) for i, (a, b) in enumerate(zip(ys, want)) if abs(a - b) > 0.01]
        print(f'  graph: {len(ys)} points vs {len(want)} evals; mismatches {gm[:5]}')
main()
