# Durga Studio: design spec (owner: Iris)

A calm, dense, professional analysis desk. The board is the hero; numbers are tabular and never jump; colour means something.

## 1. What is in this folder
| File | Use |
|---|---|
| `tokens.css` | Colours, type, spacing. Themes via `<html data-theme="dark\|light" data-board="slate\|walnut\|moss\|paper">` |
| `studio.css` | Component styles and responsive rules. Copy into the app and reuse the class names |
| `pieces/{w,b}{KQRBNP}.svg`, `pieces/sprite.svg` | Original piece set (drawn for this project, no third-party licence). Regenerate with `pieces/make_pieces.py` |
| `icons/*.svg` | 16px toolbar icons. Do **not** use emoji or ⏮▶ characters (they render as colour emoji) |
| `review/bidi.mjs` | Zero-dependency headless Firefox driver (click, drag, keys, viewport, screenshot, console errors, overflow check). Self-test: `node --experimental-websocket selftest.mjs` |
| `mockup/index.html` | Static reference: `?view=analyse\|review\|settings&theme=&board=`. **All numbers in it are invented** |
| `shots/` | Reference screenshots. `shots/shoot.sh name W,H "query"` |

The mockup JS is throwaway; its DOM structure is the contract.

Fonts: Manrope (UI), JetBrains Mono (eval chips). Both are installed here; keep the fallback stack in `tokens.css`. No web-font CDN, the app must work offline.

## 2. Layout
- Top bar 56px: brand, mode tabs (**Analyse**, **Game review**), actions (New, Open PGN, Save PGN, FEN, Settings, Theme).
- Workspace: stage (player strip, eval bar + board, player strip, navigation) and a 430px panel.
- The board is square and sized from available height and width. **The page never scrolls on desktop**; only the move list scrolls.
- ≤1100px: 360px panel, "Time" stat hidden. ≤820px: single column, page scrolls, secondary top-bar actions hidden (move them to a menu, do not lose them). ≤560px: mode tabs drop to their own full-width row.

## 3. Board
- Move by click-click **and** drag. Selecting a piece shows a dot on empty targets and a ring on captures. Illegal drop snaps back silently.
- States: last move (yellow), selection (teal), check (red radial on king), all defined in `studio.css`.
- Promotion: a 4-piece picker (Q R B N) over the promotion file; Esc or outside click cancels. Never auto-queen.
- Coordinates inside the edge squares; flipping reverses coordinates, player strips and eval bar together.
- Arrows: SVG overlay, `viewBox="0 0 8 8"`. Line 1 solid and thick, lines 2 and 3 thinner and fainter. `A` toggles. Clear arrows **immediately** when the position changes; never show arrows from a stale search.
- Piece slide 120ms; none with `prefers-reduced-motion`.

## 4. Analysis panel
**Engine card:** on/off switch, engine name (from `id name`; the UI never shows an Elo or rating for any engine), threads/hash/lines, Stop/Resume. Then a large score, depth/seldepth, nodes, speed, time, then one row per MultiPV line.

- **Scores are always from White's point of view.** UCI reports side-to-move: negate when Black is to move. `+1.25`, `−0.40`, `0.00`, `#5` (White mates), `#−3` (Black mates).
- Nodes `14.2 M`; speed `2.10 Mn/s`; time `6.8 s`, then `1:04`.
- PV in SAN with move numbers (`10…Qc7` when Black moves first). First move bold. Clicking a row expands it; clicking a move in it plays the line to that point as a variation.
- Keep PV row height stable while searching (rows are reserved, one line, ellipsis).
- Repaint at most 10×/s. Ignore `lowerbound`/`upperbound` lines for display. Discard output of a superseded search (after `stop`, wait for `bestmove` before the next `position`).
- Lines setting is disabled, with a tooltip, if the engine has no `MultiPV` option. Clamp all options to the engine's advertised min/max. Settings renders any other option the engine reports under a collapsed **Advanced** section (spin → number, check → switch, combo → select, string → text, button → button), per `docs/UCI_CONTRACT.md`.
- "Stop analysis" = never / after N seconds / at depth N; show the matching number field when chosen.

**Eval bar:** White's share = `wp(cp)` (section 5). Label sits on the leading side's end, unsigned (`2.6`, `#5`); from 10 pawns up drop the decimal (`10`) so it fits the bar.

**Move list:** current move highlighted and kept in view. Playing a different move from the middle of a game creates a variation (indented row below); it must **never overwrite the loaded game**.

## 5. Game review
Flow: load PGN → "Review game" button with a **Search per position** choice: **Quick · 250k nodes / Standard · 1M nodes / Deep · 4M nodes** (a node budget, not a time, so reviewing the same game again gives the same result; default Standard) → progress `Reviewing move 12 of 33` with Cancel (keeps partial results) → summary. MultiPV 1. Live analysis is paused while reviewing.

Once a review finishes, the setup row (search per position, run button) collapses to a small **Review again** button so the results get the height. Positions not yet reviewed are blank on the graph, not dark. If the panel cannot fit, it scrolls inside itself; it never overlaps the status line.

Panel, top to bottom: eval graph, summary table, comparison card (Played vs Best, each with score and line), move list with glyphs.

### Classification (clearly defined, show this in a "How is this judged?" tooltip)
`wp(cp) = 100 / (1 + e^(−0.00368208 · cp))` with cp clamped to ±1000; a forced mate is 100 or 0. (Logistic as used by Lichess, from memory; it is a display model fitted to human play, not a calibration of Durga.)

`loss = wp(position before) − wp(position after)`, both from the mover's side.

| Label | Glyph | loss (percentage points) |
|---|---|---|
| Inaccuracy | `?!` | ≥ 5 and < 10 |
| Mistake | `?` | ≥ 10 and < 15 |
| Blunder | `??` | ≥ 15 |

- No label if the move is the engine's best move, or the only legal move.
- Add the note "Missed mate in N" or "Allows mate in N" where true, independent of the label.
- Final mate/stalemate/draw positions are scored from the rules, not searched.
- Per-move accuracy `103.1668 · e^(−0.04354 · loss) − 3.1669`, clamped 0–100; player accuracy is the mean. Label it "Accuracy (estimate)" in the tooltip.

**Graph:** y = `wp`, White area light, dashed midline, dots on labelled moves in label colour, vertical cursor at current ply. Click or drag scrubs. 
**Critical moments:** `‹ Next ›` (keys `P` / `N`) walks labelled moves. At such a move the board shows the position **after** the played move, a badge on its destination square, and a green arrow for the best move.
**Save PGN** after review includes NAGs (`$6 $2 $4`) and `{[%eval 1.20]}` comments.

## 6. States and copy
| Situation | Status line (dot) | Behaviour |
|---|---|---|
| Searching | `Analysing position after 9…b5 · White to move` (green) | |
| Stopped | `Analysis paused · press Space to resume` (grey) | Keep last lines, dimmed |
| Limit reached | `Done · depth 24` (grey) | |
| Game over | `Checkmate · White wins` / `Stalemate · draw` | Do not start the engine |
| Engine missing | `Engine not found at <path>. Choose one in Settings.` (red) | Board stays fully usable |
| Engine crashed | `Engine stopped unexpectedly. Restart` (red, button) | No silent restart loop. Last stderr lines under a collapsed **Details** (contract §6.7) |
| No `uciok` / `readyok` in time | `The engine did not respond at start-up.` (red, Restart) | Protocol detail goes under **Details**, not in the status line |
| No `bestmove` after stop | `The engine stopped responding and was closed.` (red, Restart) | |
| Bad FEN | Inline in dialog: `That FEN isn't valid: <reason>` | Dialog stays open, board unchanged |
| Bad PGN | `Couldn't read this PGN at move 14 (Nxz9).` | Offer to load the moves up to there |
| Review tab, game loaded, not yet run | `Ready to review 34 positions.` (grey) | |
| Review tab, no moves | `Open a game, then start the review.` (grey) | |
| Empty move list | `Play a move on the board, or open a PGN.` | |

Sentence case everywhere. No exclamation marks, no jokes.

Dialogs: **FEN** (current FEN prefilled, Copy, Load). **PGN** (paste area plus file picker; drag and drop onto the window also works; multi-game files show a game picker). **Settings** (see mockup). Game load/save is PGN files; also autosave the current game locally and restore it on reload.

## 7. Keyboard
`←` `→` previous/next · `Home` `End` (also `↑` `↓`) first/last · `Space` start/stop engine · `F` flip · `A` arrows · `N` `P` next/previous critical moment · `Ctrl/⌘+O` open · `Ctrl/⌘+S` save · `T` theme · `?` shortcut sheet · `Esc` close.
Shortcuts are ignored while typing in a field.

## 8. Accessibility
Every icon button has `aria-label` and a tooltip naming its shortcut. Visible focus ring. Board squares are keyboard reachable: **Tab** into the board, then arrows move focus and Enter selects. A mouse or touch press must **not** give the board keyboard focus, so `←` `→` keep stepping through moves after a move made with the pointer and labelled (`e4, white pawn`). Labels never rely on colour alone (glyphs carry the meaning). Theme and board choice persist; first run follows `prefers-color-scheme`.

## 9. Design acceptance checklist (used for my review)
- [ ] 1440×900 and 1280×800: no page scroll, no clipped controls
- [ ] 390–820px wide: single column, nothing overflows horizontally
- [ ] Both themes and all four boards: pieces, highlights and text readable
- [ ] Scores correct in sign with Black to move and with board flipped
- [ ] No layout shift while the engine is searching
- [ ] Stale arrows/lines never visible after a position change
- [ ] Every row of the states table reachable and worded as above
- [ ] All shortcuts work; none fire inside inputs
- [ ] Promotion, castling, en passant behave correctly on the board
