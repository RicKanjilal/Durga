#!/usr/bin/env python3
"""Generates the original Durga piece set (12 SVGs + sprite). Stdlib only.
Usage: python3 make_pieces.py   (writes next to this file)"""
from pathlib import Path

BASE = 'M22 89h56a3 3 0 0 0 3-3v-3c0-4.400-3.600-8-8-8H27c-4.400 0-8 3.600-8 8v3a3 3 0 0 0 3 3z'
def path(d): return f'<path d="{d}"/>'
def circ(x, y, r): return f'<circle cx="{x}" cy="{y}" r="{r}"/>'
def rect(x, y, w, h, r): return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}"/>'

# piece -> (body shapes, detail strokes, detail fills)
PIECES = {
 'P': ([path('M42 49C42 61 37 69 30 76h40c-7-7-12-15-12-27z'), rect(35,43,30,8,4), circ(50,31,13.5), path(BASE)], [], []),
 'R': ([path('M36 41h28l3 35H33z'), path('M28 17h11v8h6.500v-8h9v8H61v-8h11v18l-8 8H36l-8-8z'), path(BASE)],
       ['M37 43h26', 'M35.500 68h29'], []),
 'B': ([path('M42 67c-1 4-5 7-11 9h38c-6-2-10-5-11-9z'), rect(35,60,30,8,4),
        path('M50 19c12 8 21 19 17.500 31-2 6-5.500 8.500-7.500 11H40c-2-2.500-5.500-5-7.500-11C29 38 38 27 50 19z'), circ(50,14,6), path(BASE)],
       ['M58 30L46.500 45'], []),
 'N': ([path('M41 18l5-10 7.500 10.500C69 22 78 37 77 55c-.500 8-2.500 15-4.500 21H32c0-10 6-15 13-21 4-3.500 5.500-6 4.500-10-4 3.500-9 5-14.500 5l-4.500 6c-3 3.500-9.500 2-10.500-3-1-4 1.500-7.500 4.500-12l8-12c1.500-5 4-8 8.500-10z'), path(BASE)],
       ['M57 26c9 6 12.500 17 11 32'], [circ(37,32,3)]),
 'Q': ([path('M34 69l-5 7h42l-5-7z'), path('M23 29l12 23 2.500-30L46 50l4-32 4 32 8.500-28L65 52l12-23-9 35H32z'),
        rect(31,61,38,9,4), circ(23,27,5), circ(37.5,20,5), circ(50,15,5), circ(62.5,20,5), circ(77,27,5), path(BASE)],
       ['M35 65.500h30'], []),
 'K': ([path('M35 69l-5 7h40l-5-7z'),
        path('M50 31c6 0 10 4 9.500 9C66 34 79 37 79 49c0 8-8 13-12 17H33c-4-4-12-9-12-17 0-12 13-15 19.500-9-.500-5 3.500-9 9.500-9z'),
        rect(31,62,38,9,4), path('M46 6h8v8h8v8h-8v10h-8V22h-8v-8h8z'), path(BASE)],
       ['M50 41v19', 'M36 66.500h28'], []),
}
STYLE = {'w': ('#FBF8F1', '#202228', '#202228'), 'b': ('#34373F', '#101114', '#E6E1D3')}

def body(piece, color):
    fill, stroke, detail = STYLE[color]
    shapes, lines, dots = PIECES[piece]
    out = f'<g fill="{fill}" stroke="{stroke}" stroke-width="3" stroke-linejoin="round">{"".join(shapes)}</g>'
    if lines:
        out += f'<g fill="none" stroke="{detail}" stroke-width="2.600" stroke-linecap="round">{"".join(path(l) for l in lines)}</g>'
    if dots:
        out += f'<g fill="{detail}">{"".join(dots)}</g>'
    return out

here = Path(__file__).resolve().parent
symbols = []
for c in 'wb':
    for p in PIECES:
        (here / f'{c}{p}.svg').write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">{body(p, c)}</svg>\n')
        symbols.append(f'<symbol id="{c}{p}" viewBox="0 0 100 100">{body(p, c)}</symbol>')
(here / 'sprite.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg">' + ''.join(symbols) + '</svg>\n')
print('wrote', len(symbols), 'pieces')
