import chess, chess.pgn, io, json, random, subprocess, sys, collections, re
R = random.Random(12345)
HERE = '/home/ric/wemmbu/data/projects/durga-38e2/workspace/tests/rook/studio_chess/'
START_FENS = [
 chess.STARTING_FEN,
 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
 '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1',
 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8',
 '4k3/P6P/8/8/8/8/p6p/4K3 w - - 0 1',
 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1',
 'rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3',
]
findings = collections.defaultdict(list)
counts = collections.Counter()
def note(kind, **kw):
    if len(findings[kind]) < 6: findings[kind].append(kw)
    counts['FAIL:'+kind] += 1

def playout(start, plies, bias):
    b = chess.Board(start); ucis = []
    last = None
    for _ in range(plies):
        ms = list(b.legal_moves)
        if not ms: break
        if bias == 'rep' and len(b.move_stack) >= 4 and R.random() < .85:
            # try to undo own last move -> repetitions
            back = chess.Move(b.move_stack[-2].to_square, b.move_stack[-2].from_square)
            if back in b.legal_moves: m = back
            else: m = R.choice(ms)
        elif bias == 'cap':
            caps = [m for m in ms if b.is_capture(m) or m.promotion]
            m = R.choice(caps) if caps and R.random() < .5 else R.choice(ms)
        elif bias == 'quiet':  # pawn-less shuffling for 50-move
            nc = [m for m in ms if not b.is_capture(m) and b.piece_type_at(m.from_square) != chess.PAWN]
            m = R.choice(nc) if nc and R.random() < .95 else R.choice(ms)
        else: m = R.choice(ms)
        ucis.append(m.uci()); b.push(m)
        if b.is_game_over(claim_draw=False) and bias != 'rep': pass
    return ucis

# ---------- collect positions ----------
games = []  # status-check games
positions = []  # (fen, perft)
gid = 0
for si, s in enumerate(START_FENS):
    for bias in ['rand', 'cap', 'cap', 'rand', 'rep', 'quiet']:
        for k in range(4 if si else 7):
            n = R.randint(30, 150)
            u = playout(s, n, bias)
            games.append({'id': gid, 'start': s, 'ucis': u, 'bias': bias}); gid += 1
for k in range(300):
    b = chess.Board(); u = []
    while not b.is_game_over(claim_draw=False) and len(u) < 400:
        m = R.choice(list(b.legal_moves)); u.append(m.uci()); b.push(m)
    games.append({'id': gid, 'start': chess.STARTING_FEN, 'ucis': u, 'bias': 'full'}); gid += 1
# endgame-ish fens with few pieces & 50 move
for k in range(20):
    b = chess.Board(None)
    b.set_piece_at(chess.E1, chess.Piece(chess.KING, True)); b.set_piece_at(chess.E8, chess.Piece(chess.KING, False))
    extra = R.sample([(chess.ROOK,1),(chess.ROOK,0),(chess.BISHOP,1),(chess.BISHOP,0),(chess.KNIGHT,1),(chess.KNIGHT,0),(chess.QUEEN,0),(chess.PAWN,1)], R.randint(0,3))
    for pt, col in extra:
        sq = R.choice([x for x in chess.SQUARES if b.piece_at(x) is None and not (pt==chess.PAWN and chess.square_rank(x) in (0,7))])
        b.set_piece_at(sq, chess.Piece(pt, bool(col)))
    b.halfmove_clock = R.choice([0, 96, 98, 99])
    if b.status() == chess.STATUS_VALID and not b.is_check() or True:
        b.turn = chess.WHITE
        if b.status() == chess.STATUS_VALID:
            games.append({'id': gid, 'start': b.fen(), 'ucis': playout(b.fen(), 12, 'quiet'), 'bias': 'endg'}); gid += 1

for g in games:
    b = chess.Board(g['start']); fens = [b.fen(en_passant='fen')]
    for u in g['ucis']:
        b.push_uci(u); fens.append(b.fen(en_passant='fen'))
    g['fens'] = fens
    idxs = set(R.sample(range(len(fens)), min(len(fens), 12)))
    for i in sorted(idxs): positions.append(fens[i])
# add forced extras: all plies of a handful of games to get ep/castling/promo coverage
R.shuffle(positions)
positions = list(dict.fromkeys(positions))
# top up with special ones
specials = [f for g in games for f in g['fens'] if ' kq ' not in f and (re.search(r' [a-h][36] ', f) )]
positions += R.sample(specials, min(len(specials), 150))
positions = list(dict.fromkeys(positions))[:2300]
print('positions', len(positions), 'games', len(games), file=sys.stderr)
perft_set = set(R.sample(range(len(positions)), 200))

# ---------- SAN variants ----------
def variants(b, m, san):
    v = []
    v.append(('exact', san, m.uci()))
    bare = san.rstrip('+#')
    if bare != san: v.append(('nosuffix', bare, m.uci()))
    if san.startswith('O-O'): v.append(('zeros', san.replace('O','0'), m.uci()))
    if m.promotion:
        v.append(('promo_noeq', bare.replace('=',''), m.uci()))
        v.append(('promo_lower', bare.replace('=Q','=q').replace('=R','=r').replace('=B','=b').replace('=N','=n'), m.uci()))
    if b.is_capture(m) and not b.is_en_passant(m) and san[0] != 'O':
        v.append(('nocapx', bare.replace('x',''), m.uci()))
    if b.piece_type_at(m.from_square) != chess.PAWN and not san.startswith('O'):
        pc = san[0]; v.append(('fullsq', pc + chess.square_name(m.from_square) + ('x' if b.is_capture(m) else '') + chess.square_name(m.to_square), m.uci()))
    v.append(('annot', bare + '!?', m.uci()))
    v.append(('suffixes', bare + '+!', m.uci())) if False else None
    if b.is_en_passant(m): v.append(('ep_suffix', bare + ' e.p.', m.uci()))
    return v

pos_cases = []
for i, f in enumerate(positions):
    b = chess.Board(f); vs = []
    for m in b.legal_moves: vs += variants(b, m, b.san(m))
    pos_cases.append({'fen': f, 'variants': [[l, t] for l, t, _ in vs], 'perft': 3 if i in perft_set else 0})

# ---------- FEN robustness ----------
base = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR'
bad_fens = [
 '', ' ', 'hello', base, base+' w', base+' w KQkq', base+' w KQkq -', base+' w KQkq - 0', base+' w KQkq - 0 1 extra', base+' w KQkq - 0 1 2 3',
 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR/8 w KQkq - 0 1', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP w KQkq - 0 1',
 'rnbqkbnrr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'rnbqkbnr/pppppppp/9/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
 'rnbqkbnr/pppppppp/44/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1','rnbqkbnr/pppppppp/0/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1', base+' W KQkq - 0 1', base+' w KQkq e9 0 1', base+' w KQkq e4 0 1', base+' w KQkq - -1 1', base+' w KQkq - x 1', base+' w KQkq - 0 0', base+' w KQkq - 0 -3',
 base+' w KQxq - 0 1', base+' w KKQQ - 0 1', base+' w KQkq - 99999999999999999999 1',
 '8/8/8/8/8/8/8/8 w - - 0 1', '4k3/8/8/8/8/8/8/8 w - - 0 1', '8/8/8/8/8/8/8/4K3 w - - 0 1',
 '4k3/8/8/8/8/8/8/3KK3 w - - 0 1', '3kk3/8/8/8/8/8/8/4K3 w - - 0 1',
 '4k3/8/8/8/8/8/8/P3K3 w - - 0 1', '4k3/8/8/8/8/8/8/p3K3 w - - 0 1', 'P3k3/8/8/8/8/8/8/4K3 w - - 0 1', '4k2p/8/8/8/8/8/8/4K3 w - - 0 1',
 '4k3/4R3/8/8/8/8/8/4K3 w - - 0 1', '4k3/8/8/8/8/8/4r3/4K3 b - - 0 1', '4k3/8/8/8/8/8/8/4K3 w - - 0 1',
 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1 ', '  rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR   w  KQkq  -  0  1',
 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1\n', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1;x',
 '4k3/8/8/8/8/8/8/4K2R w K - 0 1', '4k3/8/8/8/8/8/8/4K3 w K - 0 1', '4k3/8/8/8/8/8/8/R3K3 w K - 0 1', 'r3k3/8/8/8/8/8/8/4K3 w q - 0 1',
 '4k3/8/8/8/8/8/8/4K3 w - e3 0 1', '4k3/8/8/8/3Pp3/8/8/4K3 b - d3 0 1', '4k3/8/8/8/4pP2/8/8/4K3 b - f3 0 1', '4k3/8/8/8/4P3/8/8/4K3 b - e3 0 1',
 '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', '4k3/8/8/3pP3/8/8/8/4K3 w - d3 0 1', '4k3/8/8/3pP3/8/8/8/4K3 b - d6 0 1',
 'PPPPPPPP/PPPPPPPP/PPPPPPPP/8/8/8/8/K6k w - - 0 1', 'qqqqqqqq/qqqqqqqq/8/8/8/8/8/K6k w - - 0 1', '4k3/pppppppp/p7/8/8/8/8/4K3 w - - 0 1',
 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'.replace('K', 'X', 1),
 'é', 'a'*100000, '8/'*50000, '1'*50000 + ' w - - 0 1', ' '.join(['w']*5000), base+' w KQkq - 0 1'+' '*100000,
 '4k3/8/8/8/8/8/8/4K3 w - - 0 1'.replace('w','b'), '4k3/8/8/8/8/8/8/4K3 b - - 0 1',
]
# bad FENs in python's eyes (set_fen may throw)
fens = bad_fens

# ---------- PGN cases ----------
def rand_game(i):
    start = R.choice(START_FENS[:1]*4 + START_FENS[1:])
    g = chess.pgn.Game()
    if start != chess.STARTING_FEN: g.setup(chess.Board(start))
    g.headers['Event'] = R.choice(['Test "quoted" event', 'Club\\Champ', 'Ünïcode Cup', 'Open', '?'])
    g.headers['Site'] = R.choice(['London', '?', 'Some, Place [x]'])
    g.headers['Date'] = '2020.%02d.%02d' % (R.randint(1,12), R.randint(1,28)); g.headers['Round'] = str(R.randint(1,9))
    g.headers['White'] = R.choice(['Smith, John', 'Bob', 'A "Q" B']); g.headers['Black'] = R.choice(['Lee', 'O\'Brien', 'x\\y'])
    if R.random() < .5: g.headers['WhiteElo'] = '2500'
    g.headers['Result'] = '*'
    node = g; b = chess.Board(start)
    for ply in range(R.randint(0, 90)):
        ms = list(b.legal_moves)
        if not ms: break
        m = R.choice(ms); nd = node.add_variation(m)
        if R.random() < .15: nd.comment = R.choice(['good move', 'a {b} c'.replace('{','(').replace('}',')'), 'multi word comment here', 'x'*20, 'semi; colon'])
        if R.random() < .1: nd.starting_comment = 'pre'
        if R.random() < .15: nd.nags.add(R.choice([1,2,3,4,5,6,10,14]))
        # variations (depth up to 2)
        if R.random() < .12 and len(ms) > 1:
            alt = R.choice([x for x in ms if x != m]); v = node.add_variation(alt)
            if R.random() < .5:
                bb = b.copy(); bb.push(alt)
                if not bb.is_game_over():
                    v.add_variation(R.choice(list(bb.legal_moves)))
                    if R.random() < .3:
                        for x in v.variations[0:1]:
                            bbb = bb.copy(); bbb.push(x.move)
                            if not bbb.is_game_over(): x.add_variation(R.choice(list(bbb.legal_moves)))
            if R.random() < .3: v.comment = 'var comment'
        b.push(m); node = nd
    g.headers['Result'] = R.choice(['*', '1-0', '0-1', '1/2-1/2'])
    return g
def tree_nodes(n): return sum(1 + tree_nodes(c) for c in n.variations)
def tree_comments(n):
    out = []
    for c in n.variations:
        if c.comment: out.append(c.comment)
        if c.starting_comment: out.append(c.starting_comment)
        out += tree_comments(c)
    return out
def mainline(g): return [m.uci() for m in g.mainline_moves()]
def words(cs): return sorted(w for c in cs for w in c.split())
def norm(s): return re.sub(r'\s+', ' ', s).strip()

pgn_cases = []; expect = {}
for i in range(100):
    g = rand_game(i)
    kw = dict(columns=R.choice([80, 80, 0, 30]))
    body_ = g.accept(chess.pgn.StringExporter(headers=False, variations=True, comments=True, **kw))
    esc = lambda v: v.replace('\\', '\\\\').replace('"', '\\"')
    text = ''.join('[%s "%s"]\n' % (k, esc(v)) for k, v in g.headers.items()) + '\n' + body_
    pgn_cases.append({'name': f'rand{i}', 'text': text})
    expect[f'rand{i}'] = {'games': [g]}

# nasty
bg = chess.pgn.Game(); bn = bg; bb = chess.Board()
for u in 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 e1g1 f6e4 d2d3 e4f6 b1c3 f8e7 c1g5 e8g8 d1e2 d7d6 e1c1'.split():
    pass
seq = 'e4 e5 Nf3 Nc6 Bc4 Nf6 O-O Nxe4 d3 Nf6 Nc3 Be7 Bg5 O-O Qe2 d6 Rae1 Bg4 h3 Bh5 g4 Bg6 Nh4 Nxg4'.split()
bb = chess.Board(); bg = chess.pgn.Game(); bn = bg
for s in seq:
    m = bb.parse_san(s); bn = bn.add_variation(m); bb.push(m)
base_moves = mainline(bg); BM = len(base_moves)
def num_text(sans, fmt):
    out = []; b = chess.Board()
    for i, s in enumerate(sans):
        if i % 2 == 0: out.append(fmt['w'](i//2+1))
        elif fmt.get('b'): out.append(fmt['b'](i//2+1)) if False else None
        out.append(s)
    return out
sans = []; bb = chess.Board()
for s in seq: sans.append(s)
def mk(sep_num=lambda n: f'{n}.', glue=False, black_nums=False, lines=' ', zeros=False, nums_in_sans=sans):
    t = []
    for i, s in enumerate(nums_in_sans):
        if zeros: s = s.replace('O', '0')
        if i % 2 == 0: t.append(sep_num(i//2+1) + ('' if glue else ' ') + s)
        else: t.append((f'{i//2+1}... ' + s) if black_nums else s)
    return lines.join(t)
H7 = '[Event "E"]\n[Site "S"]\n[Date "2020.01.01"]\n[Round "1"]\n[White "W"]\n[Black "B"]\n[Result "*"]\n'
def nasty(name, text, moves=base_moves, **kw): pgn_cases.append({'name': name, 'text': text}); expect[name] = dict(moves=moves, **kw)
body = mk()
nasty('crlf', (H7 + '\n' + body + ' *\n').replace('\n', '\r\n'))
nasty('cr_only', (H7 + '\n' + body + ' *\n').replace('\n', '\r'))
nasty('bom', '﻿' + H7 + '\n' + body + ' *\n')
nasty('no_space_after_num', H7 + '\n' + mk(glue=True) + ' *\n')
nasty('black_dots', H7 + '\n' + mk(black_nums=True) + ' *\n')
nasty('black_dots_nospace', H7 + '\n' + mk(black_nums=True).replace('... ', '...') + ' *\n')
nasty('space_before_dot', H7 + '\n' + re.sub(r'(\d+)\.', r'\1 .', mk()) + ' *\n')
nasty('zeros_castle', H7 + '\n' + mk(zeros=True) + ' *\n')
nasty('one_long_line', H7 + '\n' + mk(lines=' ') * 1 + ' *')
nasty('newline_per_move', H7 + '\n' + mk(lines='\n') + '\n*\n')
nasty('very_long_line_10k_spaces', H7 + '\n' + mk(lines=' ' * 50) + ' *\n')
nasty('no_result_tag', '[Event "E"]\n[White "W"]\n\n' + body + ' 1-0\n', result_token='1-0')
nasty('no_result_at_all', '[Event "E"]\n[White "W"]\n\n' + body + '\n')
nasty('no_headers', body + ' 0-1\n', result_token='0-1')
nasty('no_headers_no_result', body)
nasty('trailing_blank_lines', H7 + '\n' + body + ' *\n\n\n\n')
nasty('tabs', H7 + '\n' + mk(lines='\t') + ' *\n')
nasty('escaped_quote', '[Event "He said \\"hi\\" \\\\ ok"]\n[Site "x"]\n\n' + body + ' *\n', header_expect={'Event': 'He said "hi" \\ ok'})
nasty('tag_extra_spaces', '[ Event   "E"  ]\n[White\t"W"]\n\n' + body + ' *\n', header_expect={'Event': 'E', 'White': 'W'})
nasty('tag_with_bracket_in_value', '[Event "a ] b"]\n[Site "x"]\n\n' + body + ' *\n', header_expect={'Event': 'a ] b'})
nasty('tag_lone_backslash', '[Event "C:\\Games\\x"]\n\n' + body + ' *\n', header_expect={'Event': 'C:\\Games\\x'})
nasty('tag_unicode', '[Event "Ünï ☃"]\n\n' + body + ' *\n', header_expect={'Event': 'Ünï ☃'})
nasty('comments_brace', H7 + '\n1. e4 {best by test} e5 {a\nmultiline\ncomment} 2. Nf3 {x} ' + ' '.join(mk().split(' 2. Nf3 ')[1:]) + ' *\n' if False else H7 + '\n1. e4 {best by test} e5 {a\nmultiline\ncomment} 2. Nf3 Nc6 {[%clk 0:01:00]} 3. Bc4 Nf6 4. O-O Nxe4 *\n', moves=base_moves[:8])
nasty('comment_with_result_and_parens', H7 + '\n1. e4 {1-0 (see) [x] "q"} e5 2. Nf3 ; line comment 0-1\nNc6 3. Bc4 *\n', moves=base_moves[:5])
nasty('semicolon_comment_paren', H7 + '\n1. e4 e5 ; ( unbalanced\n2. Nf3 Nc6 *\n', moves=base_moves[:4])
nasty('percent_escape', H7 + '\n%escaped line\n1. e4 e5 2. Nf3 Nc6 *\n', moves=base_moves[:4])
nasty('nags', H7 + '\n1. e4 $1 e5 $2 $14 2. Nf3! Nc6?! 3. Bc4!! Nf6?? 4. O-O !? Nxe4 *\n', moves=base_moves[:8])
nasty('variations', H7 + '\n1. e4 e5 (1... c5 2. Nf3 (2. Nc3 Nc6) 2... d6) 2. Nf3 (2. f4 exf4) 2... Nc6 3. Bc4 *\n', moves=base_moves[:5])
nasty('variation_first_in_game', H7 + '\n1. e4 (1. d4 d5) e5 *\n', moves=base_moves[:2])
nasty('variation_with_comment_before', H7 + '\n1. e4 e5 ({alt} 1... c5) 2. Nf3 *\n', moves=base_moves[:3])
nasty('unbalanced_close', H7 + '\n1. e4 e5 ) 2. Nf3 *\n', moves=base_moves[:3], expect_err=True)
nasty('unclosed_variation', H7 + '\n1. e4 e5 (1... c5 2. Nf3 *\n', moves=base_moves[:2], expect_err=True)
nasty('unterminated_comment', H7 + '\n1. e4 e5 {oops 2. Nf3 *\n', moves=base_moves[:2], expect_err=None)
nasty('illegal_move', H7 + '\n1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 4. Ke3 Nxe4 *\n', moves=base_moves[:0] if False else None, expect_err=True)
nasty('illegal_first_move', H7 + '\n1. e5 e5 *\n', moves=None, expect_err=True)
nasty('ambiguous_move', H7 + '\n1. Nc3 Nc6 2. Ne4 e5 3. Nf3 *\n'.replace('3. Nf3','3. Nd2') , moves=None, expect_err=True)
nasty('garbage_token', H7 + '\n1. e4 e5 2. Zz9 *\n', moves=None, expect_err=True)
nasty('null_move_dashes', H7 + '\n1. e4 -- 2. Nf3 *\n', moves=None, expect_err=None)
nasty('result_in_middle', H7 + '\n1. e4 e5 1-0 2. Nf3\n', moves=None, expect_err=None)
nasty('mate_markers', H7 + '\n1. f3 e5 2. g4 Qh4# 0-1\n', moves=['f2f3','e7e5','g2g4','d8h4'], result_token='0-1')
nasty('missing_check_marks', H7 + '\n1. f3 e5 2. g4 Qh4 0-1\n', moves=['f2f3','e7e5','g2g4','d8h4'], result_token='0-1')
nasty('extra_check_marks', H7 + '\n1. e4+ e5# 2. Nf3++ Nc6 *\n', moves=base_moves[:4])
nasty('promotion_forms', '[FEN "8/P6k/8/8/8/8/p6K/8 w - - 0 1"]\n[SetUp "1"]\n\n1. a8=Q a1=N 2. Qa7 *\n', start_fen='8/P6k/8/8/8/8/p6K/8 w - - 0 1', moves=['a7a8q','a2a1n','a8a7'])
nasty('promotion_noeq', '[FEN "8/P6k/8/8/8/8/p6K/8 w - - 0 1"]\n[SetUp "1"]\n\n1. a8Q a1N *\n', start_fen='8/P6k/8/8/8/8/p6K/8 w - - 0 1', moves=['a7a8q','a2a1n'])
nasty('promotion_lowercase', '[FEN "8/P6k/8/8/8/8/p6K/8 w - - 0 1"]\n[SetUp "1"]\n\n1. a8=q a1=n *\n', start_fen='8/P6k/8/8/8/8/p6K/8 w - - 0 1', moves=['a7a8q','a2a1n'])
fenA = 'r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 7'
nasty('fen_setup_black', f'[SetUp "1"]\n[FEN "{fenA}"]\n\n7... O-O 8. O-O-O Rf8 *\n', start_fen=fenA, moves=['e8g8','e1c1','f8f8'][:0] or None, ml=['e8g8','e1c1'], expect_err=None)
nasty('fen_no_setup_tag', f'[FEN "{fenA}"]\n\n7... O-O-O 8. O-O *\n', start_fen=fenA, moves=['e8c8','e1g1'])
nasty('fen_setup_0_but_fen', f'[SetUp "0"]\n[FEN "{fenA}"]\n\n7... O-O-O *\n', start_fen=fenA, moves=['e8c8'])
nasty('fen_bad', '[SetUp "1"]\n[FEN "garbage"]\n\n1. e4 *\n', moves=None, expect_err=True)
nasty('fen_with_ep', '[SetUp "1"]\n[FEN "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 3"]\n\n3. exd6 Kd7 *\n', start_fen='4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 3', moves=['e5d6','e8d7'])
nasty('variant_chess960', '[Variant "Chess960"]\n\n1. e4 e5 *\n', moves=None, expect_err=True)
def multi(n, last_result=True, sep='\n\n'):
    t = []
    for k in range(n):
        t.append(f'[Event "G{k}"]\n[Result "{"*" if k==n-1 and not last_result else "1-0"}"]\n\n1. e4 e5 2. Nf3 Nc6 ' + ('1-0' if not (k == n-1 and not last_result) else ''))
    return sep.join(t) + '\n'
nasty('multi3', multi(3), moves=base_moves[:4], multi=3)
nasty('multi3_no_blank_lines', multi(3, sep='\n'), moves=base_moves[:4], multi=3)
nasty('multi3_last_no_result', multi(3, last_result=False), moves=base_moves[:4], multi=3)
nasty('multi_middle_illegal', '[Event "A"]\n\n1. e4 e5 1-0\n\n[Event "B"]\n\n1. e4 e4 1-0\n\n[Event "C"]\n\n1. d4 d5 1-0\n', moves=None, multi=3, expect_err=None)
nasty('multi_no_result_tokens', '[Event "A"]\n\n1. e4 e5\n\n[Event "B"]\n\n1. d4 d5\n', moves=None, multi=2)
nasty('empty_games', '[Event "A"]\n[Result "*"]\n\n*\n\n[Event "B"]\n\n1. e4 *\n', moves=None, multi=2)
nasty('empty_input', '', moves=None, expect_err=None)
nasty('only_whitespace', '  \n\n', moves=None, expect_err=None)
nasty('only_tags', '[Event "A"]\n', moves=[], expect_err=None)
nasty('long_comment', H7 + '\n1. e4 {' + 'word '*20000 + '} e5 *\n', moves=base_moves[:2])
nasty('deep_variations', H7 + '\n1. e4 ' + '(1. d4 '*60 + ')'*60 + ' e5 *\n', moves=base_moves[:2])
nasty('lone_move_number_and_ellipsis', H7 + '\n1. e4 e5 2. ... Nf3 *\n', moves=None, expect_err=None)
nasty('move_numbers_wrong', H7 + '\n7. e4 99... e5 3. Nf3 *\n', moves=base_moves[:3])
nasty('ep_annotation_nospace', '[FEN "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 3"]\n\n3. exd6e.p. Kd7 *\n', start_fen='4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 3', moves=['e5d6','e8d7'])
nasty('ep_annotation', '[FEN "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 3"]\n\n3. exd6 e.p. Kd7 *\n', start_fen='4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 3', moves=['e5d6','e8d7'])
nasty('ep_no_fen_ep', '[FEN "4k3/8/8/3pP3/8/8/8/4K3 w - - 0 3"]\n\n3. exd6 *\n', moves=None, expect_err=True)
nasty('en_dash_result', H7 + '\n1. e4 e5 1–0\n', moves=base_moves[:2])
nasty('unicode_figurine', H7 + '\n1. e4 e5 2. ♘f3 *\n', moves=None, expect_err=None)
nasty('result_with_spaces', H7 + '\n1. e4 e5 1 - 0\n', moves=base_moves[:2])
nasty('half_result', H7 + '\n1. e4 e5 1/2 *\n', moves=base_moves[:2], expect_err=None)

# export round-trip inputs: JS exports every parsed game (done in node)
cases = {'positions': pos_cases, 'games': games, 'fens': fens, 'pgns': pgn_cases}
json.dump(cases, open(HERE + 'cases.json', 'w'))
r = subprocess.run(['node', HERE + 'harness.mjs', HERE + 'cases.json', HERE + 'out.json'], capture_output=True, text=True, timeout=1200)
if r.returncode: print(r.stderr); sys.exit(1)
out = json.load(open(HERE + 'out.json'))

# ---------- compare positions ----------
for pc, jr in zip(pos_cases, out['positions']):
    f = pc['fen']; counts['pos'] += 1
    b = chess.Board(f)
    if 'error' in jr: note('pos_js_error', fen=f, err=jr['error']); continue
    exp = {m.uci() for m in b.legal_moves}
    # movegen
    if set(jr['legal']) != exp or len(jr['legal']) != len(exp):
        note('movegen', fen=f, missing=sorted(exp - set(jr['legal'])), extra=sorted(set(jr['legal']) - exp))
    counts['movegen_moves'] += len(exp)
    # FEN
    if jr['toFEN'] != b.fen(en_passant='fen'): note('fen_roundtrip_fenmode', fen=f, js=jr['toFEN'], py=b.fen(en_passant='fen'))
    counts['fen_rt'] += 1
    if jr['toFEN'] != b.fen(en_passant='legal'): counts['fen_differs_from_legal_mode'] += 1
    # legal-mode FEN fed back
    # SAN
    for m in b.legal_moves:
        u = m.uci(); s = b.san(m); counts['san_gen'] += 1
        if jr['san'].get(u) != s: note('san_gen', fen=f, move=u, js=jr['san'].get(u), py=s)
    # SAN parse
    vs = []
    for m in b.legal_moves: vs += variants(b, m, b.san(m))
    for (label, text, want), got in zip(vs, jr['parse']):
        counts['parse:'+label] += 1
        if got != want: note('san_parse:' + label, fen=f, text=text, want=want, got=got); 
    # insufficient
    pins = b.is_insufficient_material()
    if jr['insufficient'] != pins: note('insufficient_material_pos', fen=f, js=jr['insufficient'], py=pins)
    counts['insuff_cmp'] += 1
    if jr['check'] != b.is_check(): note('check', fen=f)
    if 'perft' in jr:
        def perft(bd, d):
            if d == 0: return 1
            if d == 1: return bd.legal_moves.count()
            n = 0
            for m in list(bd.legal_moves):
                bd.push(m); n += perft(bd, d-1); bd.pop()
            return n
        counts['perft3'] += 1
        pv = perft(b, 3)
        if pv != jr['perft']: note('perft3', fen=f, js=jr['perft'], py=pv)
    # FEN with legal-mode ep fed to JS: same legal moves? (round trip of python default)
# ---------- compare game status ----------
for g, jr in zip(games, out['games']):
    counts['game'] += 1
    if 'error' in jr: note('game_js_error', id=g['id'], err=jr['error'], start=g['start']); continue
    b = chess.Board(g['start'])
    def pystatus(bd):
        if bd.is_checkmate(): return 'Checkmate'
        if bd.is_stalemate(): return 'Stalemate'
        if bd.is_insufficient_material(): return 'Insufficient material'
        if bd.halfmove_clock >= 100: return 'Fifty-move rule'
        if bd.is_repetition(3): return 'Threefold repetition'
        return None
    seq = [pystatus(b)]
    for u in g['ucis']:
        b.push_uci(u); seq.append(pystatus(b))
    for i, (p, j) in enumerate(zip(seq, jr['status'])):
        counts['status_nodes'] += 1
        jj = j['reason'] if j else None
        if p: counts['status:' + p] += 1
        if p != jj:
            note('status', id=g['id'], ply=i, start=g['start'], ucis=g['ucis'][:i], py=p, js=jj)
    uc = jr['uciPosition']
    if uc['moves'] != g['ucis']: note('uciPosition', id=g['id'])
    # python can_claim_* at each node for reference
b = None
# ---------- FEN robustness ----------
for f, jr in zip(fens, out['fens']):
    counts['fen_robust'] += 1
    try:
        pb = chess.Board(f); pst = pb.status(); pok = (pst == chess.STATUS_VALID)
    except Exception as e:
        pok = False; pst = None
    if jr['ms'] > 1000: note('fen_slow', fen=f[:60], ms=jr['ms'])
    if jr['ok'] != pok:
        counts['fen_accept_mismatch'] += 1
        print('FENMISMATCH', repr(f[:90]), 'js', jr['ok'], jr.get('error'), '| py', pok, pst)
        findings['fen_accept_mismatch'].append(dict(fen=f[:100], js_ok=jr['ok'], js_err=jr.get('error'), py_ok=pok, py_status=str(chess.Status(pst)) if pst else 'exc'))
    elif jr['ok']:
        if jr['toFEN'] != pb.fen(en_passant='fen'):
            findings['fen_accepted_diff_output'].append(dict(fen=f[:100], js=jr['toFEN'], py=pb.fen(en_passant='fen')))
    if not jr['ok'] and not jr.get('custom'): findings['fen_non_FenError_throw'].append(dict(fen=f[:80], err=jr['error']))

# ---------- compare PGN ----------
def hdr_ok(js, py):
    return all(js.get(k) == v for k, v in py.items())
for pc, jr in zip(pgn_cases, out['pgns']):
    name = pc['name']; e = expect[name]; counts['pgn_cases'] += 1
    if 'thrown' in jr: note('pgn_thrown_' + 'unexpected', name=name, err=jr['thrown']); continue
    if name.startswith('rand'):
        g = e['games'][0]; counts['pgn_rand'] += 1
        if not jr['games'] or jr['errors']:
            note('pgn_rand_parse', name=name, errors=jr['errors'], text=pc['text'][:400]); continue
        js = jr['games'][0]
        pm = mainline(g)
        if js['main'] != pm: note('pgn_rand_mainline', name=name, js=js['main'][:10], py=pm[:10], text=pc['text'][:300])
        if not hdr_ok(js['headers'], {k: v for k, v in g.headers.items()}): note('pgn_rand_headers', name=name, js=js['headers'], py=dict(g.headers))
        if js['nodes'] != tree_nodes(g): note('pgn_rand_nodes', name=name, js=js['nodes'], py=tree_nodes(g))
        if words(js['comments']) != words(tree_comments(g) + ([g.comment] if g.comment else [])):
            note('pgn_rand_comments', name=name, js=js['comments'][:5], py=tree_comments(g)[:5])
        pn = []; n = g
        while n.variations: n = n.variations[0]; pn.append(sorted(n.nags))
        if [sorted(x) for x in js['nags']] != pn: note('pgn_rand_nags', name=name)
        # SAN in JS main vs python
        # export roundtrip
        counts['pgn_export_rt'] += 1
        ex = js.get('export')
        if ex is None: note('pgn_export_js_error', name=name, err=js.get('exportError')); continue
        pg = chess.pgn.read_game(io.StringIO(ex))
        if pg is None or pg.errors: note('pgn_export_py_errors', name=name, errors=[str(x) for x in (pg.errors if pg else ['None'])], text=ex[:500]); continue
        if mainline(pg) != pm: note('pgn_export_mainline', name=name, text=ex[:400])
        if tree_nodes(pg) != tree_nodes(g): note('pgn_export_nodes', name=name, py=tree_nodes(pg), orig=tree_nodes(g), text=ex[:600])
        if words(tree_comments(pg) + ([pg.comment] if pg.comment else [])) != words(tree_comments(g) + ([g.comment] if g.comment else [])): note('pgn_export_comments', name=name, text=ex[:600], got=tree_comments(pg)[:4], want=tree_comments(g)[:4])
        pn2 = []; n = pg
        while n.variations: n = n.variations[0]; pn2.append(sorted(n.nags))
        if pn2 != pn: note('pgn_export_nags', name=name)
        for k, v in g.headers.items():
            if pg.headers.get(k) != esc(v): note('pgn_export_headers', name=name, key=k, want=v, got=pg.headers.get(k))
        for k in ['Event','Site','Date','Round','White','Black','Result']:
            if k not in pg.headers: note('pgn_export_str_missing', name=name, key=k)
        if list(pg.headers.keys())[:7] != ['Event','Site','Date','Round','White','Black','Result']: note('pgn_export_str_order', name=name, keys=list(pg.headers.keys()))
        if g.board().fen() != chess.STARTING_FEN and pg.board().fen() != g.board().fen(): note('pgn_export_fen', name=name, py=pg.board().fen(), want=g.board().fen())
        # re-import JS export in JS? done below via second pass
        long_lines = [l for l in ex.split('\n') if len(l) > 80]
        if long_lines: note('pgn_export_long_line', name=name, line=long_lines[0][:100])
        continue
    # nasty cases
    err = e.get('expect_err'); moves = e.get('moves')
    ng = len(jr['games'])
    if e.get('multi') and ng + len(jr['errors']) != e['multi']:
        note('pgn_multi_count', name=name, games=ng, errors=len(jr['errors']), want=e['multi'])
    if e.get('multi') and not err and moves is not None:
        bad = [i for i, g in enumerate(jr['games']) if g['main'] != moves]
        if bad or jr['errors']: note('pgn_multi_content', name=name, errors=jr['errors'])
        continue
    if err is True:
        # must flag: error entry or parsePgn throwing
        if not jr['errors'] and 'parsePgnError' not in jr:
            note('pgn_illegal_not_flagged', name=name, main=(jr['games'][0]['main'] if jr['games'] else None))
        else:
            counts['pgn_illegal_flagged'] += 1
            if jr['errors'] and jr['errors'][0].get('partial') is not None:
                pass
        continue
    if moves is not None:
        if jr['errors'] or not jr['games']:
            note('pgn_nasty_rejected', name=name, errors=jr['errors'], parsePgnError=jr.get('parsePgnError'))
            continue
        js = jr['games'][0]
        if js['main'] != moves: note('pgn_nasty_mainline', name=name, js=js['main'][:12], want=moves[:12])
        if 'header_expect' in e and not hdr_ok(js['headers'], e['header_expect']): note('pgn_nasty_headers', name=name, js={k: js['headers'].get(k) for k in e['header_expect']}, want=e['header_expect'])
        if 'result_token' in e and js['headers'].get('Result') != e['result_token']: note('pgn_nasty_result', name=name, js=js['headers'].get('Result'), want=e['result_token'])
        if 'start_fen' in e and js['start'] != chess.Board(e['start_fen']).fen(en_passant='fen'): note('pgn_nasty_start', name=name, js=js['start'])
        # cross-check python on the same text
        pg = chess.pgn.read_game(io.StringIO(pc['text'].lstrip('﻿')))
        counts['pgn_nasty_ok'] += 1
    elif err is None:
        counts['pgn_nasty_info'] += 1
    # record info for manual review
    findings['_info_' + name].append(dict(games=[g['main'] for g in jr['games']][:3], errors=jr['errors'], parsePgnError=jr.get('parsePgnError')))

# python's view of the nasty ones (to describe legitimacy)
json.dump({'counts': counts, 'findings': findings}, open(HERE + 'report.json', 'w'), indent=1, default=str)
print(json.dumps(counts, indent=1, sort_keys=True))
for k, v in findings.items():
    if k.startswith('_info_'): print(k, json.dumps(v, default=str)[:300]); continue
    print('\n==', k, len([1]) , len(v)); [print('  ', json.dumps(x, default=str)[:600]) for x in v[:4]]
