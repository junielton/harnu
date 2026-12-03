# Return here by session: design decisions

Approved 2026-12-02 with the spec `docs/specs/2026-12-02-your-move-by-session/spec.md` (D-3:
layout A). "Measured" means in this mockup, headless Chromium, the app's tokens, 79 invented cards
in 27 sessions.

## Why the panel changes

The shipped panel draws one amber box per card. At 280px it shows 4 cards of 2 sessions; the
whole queue is 15.6 screens and 3 clicks on "more", and the first 25 cards cover 5 of 27 sessions.
The session name repeats on every card and is cut to about 3 letters, and in a short queue opening
a card moves it up 156px because the dock grows upward.

## Approved: A, next ask on the row

The row is the ask that has waited longest; the session's other cards sit under it.

- 8 sessions visible (was 2), the whole list 3.3 screens (was 15.6), no "more" button. Answering
  still costs one click to open and one to answer.
- A session with one card: the click opens that card. No middle level, and no count is drawn.
- A session with 14 cards: the same click opens the oldest card. The 13 others are 28px rows below
  it; a click opens one in place and closes no other card. Auto-closing a card above would pull the
  clicked row away from the pointer.
- The dock count is the number of **sessions** (27), matching the rows. Cards are in its tooltip
  and accessible name.
- Order is oldest first, for sessions and inside a session. New things join at the end, so no row
  moves; rows re-sort only when the panel is opened again.

## Not chosen

- **B, names only.** One 28px line per session with no ask and no folder. It fits 13 sessions, but
  every ask stays hidden until a click, so the operator cannot see what each session wants before
  opening it (spec G-2).
- **C, one session at a time.** A click replaces the list with that session. Nothing nests, but
  every visit costs one more click to come back, and it hides the other 26 sessions while one is
  open.
- **Today** was drawn only for comparison and is not in this bundle.

## Not built

- **Reopening a card** after Not for me or Already handled (spec NG-3). The review page drew a
  button for it; this bundle does not. Closed cards stay readable in Settings for 7 days.
- **Closing every card of a session at once** (spec NG-2). It would be the only dock button that
  closes cards nobody read. A reply in the session already closes its older judge cards, and Start
  fresh covers the backlog.

## No jump

- Answer or exit: the counts drop at once; the card keeps its exact height and says "Sent: ..." or
  "Already handled". It leaves 200ms after both pointer and focus are out of the panel. A card
  closed at its source follows the same rule.
- The open body has one fixed height, `min(380px, 45vh)` (today it is a maximum). Cost: empty space
  when 1 or 2 sessions are left. With a single session, its card starts open.

## Sizes and tokens

No new colour, radius or motion token. `design.md` takes these sizes first, in the same PR as S-2:

| Piece                          | Size                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| Session row                    | 46px: name line 24px, ask line 22px; padding 12px, gap 8px                                                                     |
| Name line                      | name 12.5/18, weight 500, `--text`; folder 11px `--text-3`, at most 34%, hidden under 240px                                    |
| Ask line                       | 12/16, `--text-2`; `--text` when open                                                                                          |
| Ask row inside an open session | 28px                                                                                                                           |
| Right lane                     | 28px: age on line 1 (11px, `--text-3`, largest unit only, full clock in the tooltip), count on line 2 (11px, 600, `--warning`) |
| Lane right edge                | the dock chevron's x: 12px from the edge, the 10px scrollbar gutter included                                                   |
| Open body                      | fixed `min(380px, 45vh)`                                                                                                       |

- Hover and focus are the sidebar's Row states: a 2px `--text-2` / 3px `--text` left bar and lit
  text. No fill, no box. The age swaps with the chevron in the same box.
- An open session is one `--surface` with painted `--border` hairlines and a sticky name line. The
  card body keeps today's styles without the amber box; the kind moves from the badge to the line
  "Decide · Blocks: ...".
- Paging: 25 cards inside an open session; sessions page at 50.

## Keyboard

One tab stop. Up, Down, Home and End move; Enter or Right opens, Right again enters the buttons;
Left or Esc goes back. After an answer, focus goes to the session's next card, then the next
session, then the dock head.

## Settings: Start fresh from now

Same row as Inspect selected session. The number of cards is shown before the click and again on
the confirm button. Cancel takes the first button's exact place and width, so a double click closes
nothing. Esc cancels only the confirm. Closed cards show the reason "started fresh".

## Found on the way

The app's focus ring (`--accent-line`) measures 1.35 to 2.3:1 in all 13 themes, and `--text-4`
2 to 3.2:1 in five dark themes. Both are outside this change.
