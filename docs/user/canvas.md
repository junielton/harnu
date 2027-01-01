# Canvas pane

A **canvas** is a whiteboard that lives in your worktree as a file. Harnu opens it in a pane beside the terminal, so you can look at a diagram while you talk to the agent about it — rather than putting the drawing on top of the conversation.

You draw on it, and so does the agent. A session can put a diagram, a screenshot or a summary card straight onto the board (see [When the agent draws](#when-the-agent-draws)), and what it draws is yours to move, rename, rewire and delete — not a picture you have to ask it to redo. [What is not built yet](#what-is-not-built-yet) at the bottom says plainly what is still missing.

## Opening one

A canvas is any file named `<something>.harnucanvas.json`. There are two ways in:

- **You open it.** Open the **Explorer** from the dots (`…`) menu at the right end of a tab strip and click the **eye** icon on that row — the same gesture that opens any other file, routed to the canvas pane instead of the text viewer.
- **The agent opens it for you.** When an agent hands you a file with `open_file`, a `*.harnucanvas.json` lands in the canvas pane rather than the text viewer. It opens **in the background**, exactly like any other file an agent opens: the pane appears in the folder that asked for it and is badged as unseen — it never yanks you away from what you were looking at.

The name is what decides this, and it has to be the whole `.harnucanvas.json` ending. An ordinary `.json` file — `package.json`, `tsconfig.json`, a file that merely happens to be called `harnucanvas.json` — keeps opening as plain text, from either route. Boards saved under the old name, `<something>.capycanvas.json`, still open and save exactly as before; only new boards get the `.harnucanvas.json` name.

A canvas whose contents are broken still opens **in the canvas pane**, showing the refusal explained in [When it can't open a file](#when-it-cant-open-a-file). It never silently falls back to the text viewer, so what you get told is what is actually wrong with the board.

Where those files live, and why they are per-worktree and gitignored by default, is covered in [Folders and worktrees](folders-and-worktrees.md#canvas-files-in-a-worktree-groundwork--no-ui-yet).

Ask a session to draw something and it creates the file for you, then opens this pane on it — that is the usual way you get your first canvas. To write one by hand instead:

```json
{
  "capycanvas": 1,
  "meta": { "title": "Scratch board" },
  "nodes": [
    { "id": "n-1", "shape": "box", "x": 40, "y": 40, "label": "Browser", "origin": "operator" },
    { "id": "n-2", "shape": "box", "x": 320, "y": 200, "label": "Main", "origin": "operator" },
    {
      "id": "n-3",
      "shape": "text",
      "x": 40,
      "y": 220,
      "label": "one PTY per session",
      "origin": "operator"
    }
  ],
  "edges": [{ "id": "e-1", "source": "n-1", "target": "n-2", "label": "IPC", "origin": "operator" }]
}
```

Save that as `.harnu/out/canvas/board.harnucanvas.json` inside a worktree and open it — that path is also the board a session draws on by default.

## Reading the board

- **Boxes** are labelled rounded rectangles. **Ellipses** and **diamonds** are labelled too, and look like boxes with a different outline: use an ellipse for a state or a start/end point, and a diamond for a decision in a flow. **Text** nodes are bare labels with no frame, for annotations. **Image** nodes show a picture stored next to the canvas in `assets/`.
- **Arrows** are routed for you, unless you [choose their line](#the-line-of-an-arrow): a soft curve between neighbouring shapes, a path with rounded corners when something is in the way. They go around other shapes and frame names, they keep unrelated arrows apart when there is room (on a crowded or hand-placed board two can still share a line), and their label sits in a rounded tag, in the arrow's colour, where it covers the least unless you [put it somewhere yourself](#writing-on-an-arrow-and-moving-its-text). Moving a shape routes them again: while you drag it, its arrows follow as straight lines, and the whole board is routed when you let go.
- A box can carry an **icon** and a **subtitle**, a second line under its name. A subtitle needs a box of some height; on a short one only the name shows, and hovering shows both. A session sets them, and so can you: see [A box's subtitle and icon](#a-boxs-subtitle-and-icon).
- The dotted grid behind everything is what makes panning legible — without it, dragging an empty area looks like nothing happening.

## Frames

A **frame** is a named dashed outline around a group of shapes, for a phase of a plan. A session draws it, and Harnu sizes it around the shapes it was given. Select one by clicking its outline or its name; you can rename it (double-click), change its colour and delete it, which leaves the shapes inside. You cannot move, resize, duplicate or connect a frame, and clicks inside it reach the shapes. The Eraser takes a frame only on its outline or name, and a selection box never picks it. Moving a shape by hand does not move its frame; the frame is fitted again the next time a session draws on the board.

## Long labels

A label in a box, ellipse or diamond never leaves its shape. It wraps onto as many lines as the shape has room for, and keeps any line break it already has. A word too long for one line is split.

When the text still does not fit, it ends in **…**; hover the shape to read all of it. Make the shape bigger, or the text smaller, to show more. A diamond has the least room for text, then an ellipse, then a box. **Text** nodes and image captions do not wrap.

Wrapping only changes what you see. The saved file holds the label exactly as it was typed.

## The toolbar

A small bar floats at the top of the board, next to the zoom controls. Each button is a **tool**, and the tool decides what a click or a drag on the board does. You start on **Select**.

| Tool          | Shortcut     | What it does                                                                                                      |
| ------------- | ------------ | ----------------------------------------------------------------------------------------------------------------- |
| **Lock**      | **Q**        | Keeps the tool you picked after you draw something (see below).                                                   |
| **Hand**      | **H**        | Drag anywhere to move the board. Nothing is selected or moved, even if you start on a box.                        |
| **Select**    | **V**, **1** | The default. Click to select, drag on empty board to select everything inside a rectangle, drag a box to move it. |
| **Rectangle** | **R**, **2** | Click to place a box, or drag to draw one to the size you want.                                                   |
| **Diamond**   | **D**, **3** | Click to place a diamond, or drag to draw one to the size you want.                                               |
| **Ellipse**   | **O**, **4** | Click to place an ellipse, or drag to draw one to the size you want.                                              |
| **Arrow**     | **A**, **5** | Drag from one shape to another to connect them. The shape it would join lights up before you press.               |
| **Text**      | **T**, **6** | Click anywhere to place a bare label and type.                                                                    |
| **Eraser**    | **E**, **0** | Click a box or arrow to delete it, or drag across several to delete them all.                                     |

Hover a button to see its shortcut. The active tool is highlighted, and a short hint under the bar tells you what it does; each hint goes away after you have used that tool once.

Shortcuts only work while the canvas pane has focus, never while you are typing a name, and never together with **Ctrl/⌘** or **Alt** — so **Ctrl/⌘ + D** (duplicate), **Ctrl/⌘ + A** and the rest keep their usual meaning.

**After you create something, Harnu goes back to Select**, so you draw one thing and are straight back to moving things around. Turn on **Lock** (the padlock, or **Q**) to stay on the tool for as long as you want; press it again to let go.

**Esc** backs out one step at a time: it cancels a shape or arrow you are in the middle of making, otherwise it switches to Select, otherwise it clears the selection. Beside a Roadmap or Review, each of those Esc presses stays in the canvas; only an Esc with nothing left to back out of closes the view.

In a very narrow pane the toolbar wraps onto extra rows underneath rather than running off the edge or sitting on top of the zoom controls.

## Moving around

- **Hold Space and drag** to pan, from any tool. Letting go of Space puts you back on the tool you were using. The toolbar keeps showing that tool while you pan.
- **Right-click and drag** to pan, in every tool.
- Or pick the **Hand** tool and drag.
- **Scroll** to move the board: the mouse wheel, or two fingers on a touchpad, up, down and sideways. Hold **Shift** to move sideways with an ordinary wheel. It works in every tool, and also while you are dragging: the shape, arrow or selection box you are pulling stays under the pointer.
- **Ctrl** (or **⌘**) **+ scroll**, or a pinch, to zoom at the pointer. The percentage beside the zoom buttons follows.
- A scroll over the toolbar, the zoom buttons, the panel, a menu or a text field you are typing in leaves the board where it is.
- The floating cluster in the top-left has **Fit to view**, **zoom out**, the current percentage, and **zoom in**.

Fit leaves a 40 px margin all round, and keeps every shape below the toolbar and the hint under it. A board too large to fit even at the smallest zoom (20%) is centred at that zoom.

Fit runs when the board first opens, and when you press it. A board that opens behind another tab is fitted the first time you look at it. It does **not** run on a reload — if the file changes while you are reading it, the board redraws and your view stays exactly where you put it.

## Drawing

What a click or a drag does depends on the tool:

| Tool          | Click on empty board                        | Drag on empty board                                                             | Click a box                                                     | Drag from a box                                                 |
| ------------- | ------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------- |
| **Select**    | Clears the selection.                       | Draws a selection rectangle around whatever it touches.                         | Selects it.                                                     | Moves it, and anything else selected.                           |
| **Hand**      | Nothing.                                    | Pans the board.                                                                 | Nothing.                                                        | Pans the board; the box does not move.                          |
| **Rectangle** | Places a standard-size box on the spot.     | Draws a box to the size you dragged (never smaller than a small minimum).       | Places a new box on top of it.                                  | Draws a new box over it; the old one stays put.                 |
| **Diamond**   | Places a standard-size diamond on the spot. | Draws a diamond to the size you dragged (never smaller than a small minimum).   | Places a new diamond on top of it.                              | Draws a new diamond over it; the old one stays put.             |
| **Ellipse**   | Places a standard-size ellipse on the spot. | Draws an ellipse to the size you dragged (never smaller than a small minimum).  | Places a new ellipse on top of it.                              | Draws a new ellipse over it; the old one stays put.             |
| **Arrow**     | Nothing.                                    | Nothing, unless it starts within a short reach of a shape: that draws an arrow. | Starts an arrow that you draw click by click.                   | Draws the arrow; let go on or near another shape to connect it. |
| **Text**      | Places a label and opens it for typing.     | Same as a click.                                                                | On a text label, edits it. On a box, places a new label on top. | Nothing.                                                        |
| **Eraser**    | Nothing.                                    | Everything the pointer crosses fades; letting go deletes all of it.             | Deletes it.                                                     | Same as a drag on empty board.                                  |

A few things worth knowing:

- **A new box, diamond, ellipse or label opens its name field straight away** — just type. **Enter** keeps the name, **Esc** throws it away. Leave a new text label empty and it disappears; a new box, diamond or ellipse stays, unnamed.
- **An arrow only ever joins two shapes.** While you draw, the arrow follows the pointer and the shape it would join is outlined; letting go within a short reach of that shape is enough. Let go on empty board, or back on the shape you started from, and nothing is made. The arrow can start from anywhere on a shape, or just outside it, not only from its four dots.
- **Or draw it click by click.** In the Arrow tool, click a shape without dragging, then click on the board wherever the arrow should turn; each click adds a [bend](#shaping-the-path-of-an-arrow), up to 20. Click another shape to end it. The arrow follows the pointer meanwhile, and the whole of it is one undo step. While you draw it, **Delete**, **Enter** and the copy and paste keys do nothing. **Esc**, a double-click on empty board, another tool or leaving the pane gives it up; holding **Space** moves the board and the arrow waits. A double-click on the first shape still opens its name.
- **A step in the middle of an arrow.** In Select, drag one shape that has no arrows onto an arrow (several selected shapes moved together split nothing). Once the pointer is close to the line, the line lights up; let go there and the shape becomes the middle step: the arrow now ends at it, keeping its text, and a new arrow in the same style goes on to where the old one went. The start head stays on the first half and the end head moves to the second. Bends and corners you had dragged, and the place you had given the text, are reset. Let go away from the line, or press **Esc** while dragging, and the shape only moves. One undo takes the move and both arrows back. A shape that already has an arrow, a frame and a group of shapes never light a line. If the arrow moves with dashes, both halves ask to move and count as two of the [eight things that can move at once](#styling-shapes-and-arrows).
- **Taking a step out.** Select one shape that has exactly one arrow coming in and one going out, and press **Delete** or **Backspace**: the shape goes and the arrow that came in now runs to where the other one went. It keeps its text, colour and start head and takes the end head of the arrow that left; the text of that arrow is lost, and bends and corners you had dragged, and the place you had given the text, are reset. One undo brings back the shape and both arrows. The shape is deleted as usual, with every arrow on it, when it has any other number of arrows, when both come from and go to the same shape, when its two neighbours already have an arrow going that way, when more than one thing is selected, and for a frame. The **Eraser**, a cut and a session removing a shape never join.
- **The next step, from the keyboard.** In Select, with one shape selected, hold **Ctrl** (**⌘** on macOS) and press an arrow key: a faint outline of the next shape appears on that side, already joined by an arrow that runs as it will once made. The one exception: when other shapes (the other new ones included) leave an automatic arrow no clear way, the faint line is a plain cornered one, and the arrow finds its way round once made. To the left the arrow is made with the **Elbow** [line](#styling-arrows) when that runs clear from side to side, so a leftward flow reads as one line; **Automatic** puts it back. Press the same key again for one more beside it, up to six; another arrow key starts again on that side. Let go of **Ctrl/⌘** to make them, in one undo step, with the first one's name open for typing. **Esc** makes nothing, and so does doing anything else meanwhile. With the keyboard in the open text of a box, these keys belong to the text; click the box to use them on the board, and the text stays open. A box or an ellipse repeats itself at its size; from a diamond, a text, an image or a card you get a box. The new shapes step further out rather than land on another one, join the frame of the shape they come from, and the board scrolls to them if they would be out of sight. Where the window manager keeps **Ctrl** and an arrow key for itself, the app never sees them.
- **The eraser is one undo step.** A single stroke can remove many things at once, arrows attached to erased boxes go with them, and one **Ctrl/⌘ + Z** brings them all back. **Esc** during a stroke cancels it and nothing is deleted. If you let go outside the pane, the stroke still finishes and deletes what it marked.
- **A shape you let go of outside the pane is still drawn**, to the size you dragged. An arrow let go outside is cancelled.
- **Shapes may overlap.** Placing or drawing a shape on top of another one is allowed.
- **Shapes snap to a grid** as you move them, so a drag lands on the nearest grid step rather than exactly where you let go.

Everything else:

| To do this            | Do this                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------- |
| Rename something      | **Double-click** it in Select, Hand or Arrow. **Enter** keeps the new name, **Esc** throws it away.           |
| Write on an arrow     | **Double-click** it in Select, Hand or Arrow, or select one arrow and press **Enter**.                        |
| Place a label quickly | **Double-click** empty board in Select.                                                                       |
| Add the next step     | Select one shape, hold **Ctrl/⌘** and press an arrow key, then let go of **Ctrl/⌘**.                          |
| Connect two things    | Use the Arrow tool, or in Select hover a box and drag from one of the four dots on its edge onto another box. |
| Select several        | Drag a rectangle round them in Select (no modifier needed), or **Ctrl/⌘ + A** for everything.                 |
| Add to a selection    | **Shift + drag** a rectangle, or **Shift** or **Ctrl/⌘ + click** a box or arrow to toggle it in or out.       |
| Resize                | Select a shape and drag one of its handles.                                                                   |
| Delete                | **Delete**, **Backspace** or the Eraser. Its arrows go too, or a [step](#drawing) is joined over.             |
| Duplicate             | Select, then **Ctrl/⌘ + D**. The arrows between the selected shapes are copied too.                           |
| Copy, cut, paste      | **Ctrl/⌘ + C**, **X**, **V** — see [Copy, cut and paste](#copy-cut-and-paste).                                |
| Add an image          | Paste a screenshot onto the board, or drag an image file onto it.                                             |
| Undo / redo           | **Ctrl/⌘ + Z** and **Ctrl/⌘ + Shift + Z**, or the two arrows in the header.                                   |
| Clear the selection   | **Esc**, or a plain click on empty board in Select.                                                           |

**Renaming in the shape tools and Text.** In Rectangle, Diamond, Ellipse and Text the very first click already places a shape, so a double-click on an existing box places a new shape and opens it for typing instead of renaming the box underneath. To rename a shape that is already there, double-click it in Select (or Hand, or Arrow). In the Eraser, the first press deletes the box.

A short drag counts as a click, not a box — you can click around without littering the canvas. Switching tools never touches your undo history.

Undo history is **per pane and not saved**. Close the canvas or reload it and the history is gone; the file holds a drawing, not a timeline. The same goes for the tool: each pane starts on Select, and your choice is not written into the file.

## Copy, cut and paste

Select shapes and press **Ctrl/⌘ + C** (or **X** to cut), then **Ctrl/⌘ + V** on the same board or on another one, including a board of another folder. The keys work while the board has focus; in a text field they act on the text only.

- **What comes along.** Every selected shape and every arrow between two of them, with labels, sizes, styles and hand-made arrow paths. An arrow with one end outside the selection is left out. Frames are not copied.
- **Cut** removes what it copied and every arrow attached to it, also arrows to shapes that stay. Pasting brings back only the arrows between the pasted shapes; **undo** brings back all of them.
- **Where it lands.** Under the pointer when it is over the board, otherwise in the middle of the view. Paste again in the same place and each copy steps a little down and to the right.
- **The copies are yours.** They go on top, keep their order among themselves, stay selected, and one undo removes them all.
- **Images** are copied into the `assets/` folder of the board you paste into. Between boards of one folder, the same file is used.
- **Elsewhere.** Pasting into a text editor or a terminal gives the names of the shapes, one per line.
- **The last copy wins.** Copy a picture or some text in another program and that is what **Ctrl/⌘ + V** pastes. An image of yours is pasted onto the board; text does nothing there.

A paste that cannot be done adds nothing and says why: the board would pass its limit (2,000 shapes, 2,000 arrows, 2 MB), the paste would write more than 20 images, an image cannot be added (over 2 MB, or not what its type says), or the clipboard holds something Harnu cannot read. An image whose file is missing is left out of a copy, and Harnu says how many; **Ctrl/⌘ + D** still duplicates it.

## A box's subtitle and icon

**Subtitle.** In Select, Hand or Arrow, double-click the line under a box's name; double-clicking anywhere else on the box renames it. **Tab** while renaming moves to the subtitle, also on a box that has none yet, and **Shift+Tab** moves back. The **Subtitle** button in the Properties panel opens the same field, for one box at a time.

- **Enter** or a click elsewhere keeps both the name and the subtitle. **Esc** drops what you typed in the open field and keeps what you wrote in the other one.
- One **undo** takes back everything you wrote from opening the first field to closing the last.
- To remove a subtitle, empty the field and press **Enter**.
- A subtitle is one line. A line break you paste becomes a space.

**Icon.** Select one or more boxes and press **Icon** in the Properties panel. Pick one of the 30 icons, or **No icon** to remove it. The choice applies to every selected box, in one undo step. The arrow keys move through the icons, **Enter** chooses and **Esc** closes.

**A box grows when it has to.** Adding an icon or a subtitle to a box that is too small for it makes the box wider or taller, only as much as it needs, with its top left corner where it was. Nothing else on the board moves. A box never shrinks by itself.

The **Content** group shows only when everything selected is a box: not an ellipse, a diamond, a text label or an arrow.

## A box's text

A box can hold a longer text, written in Markdown: several parts, one under the other. The board shows only a row along the bottom of the box, with a button; the text opens in a sheet over the board.

**Reading.** Press the button in the row (in **Select** or **Hand**), or select one box and press **Text** in the Properties panel. Only one text is open at a time. **Fold**, **Esc** or the same button closes it. The sheet stays inside the pane and follows its box as you scroll and zoom. Opening, scrolling and folding change nothing on the board and leave nothing to save. You can select and copy the words, and what is too wide, such as a deep list or a table, scrolls sideways. A box lower than its row (24) shows no row: open its text with **Text**.

**Writing.** On a box that has no text yet, **Text** opens the sheet with an empty field. Otherwise double-click a part (or press **Enter** on it) to change it, or press **Write below** to add one. Line breaks show as you typed them.

- **Ctrl/⌘ + Enter** or a click elsewhere keeps what you wrote. **Esc** throws it away, and a second **Esc** folds the sheet. The line under the field says so.
- **Ctrl/⌘ + S** keeps what you are writing and saves the board.
- A click that keeps also does what you clicked: press **Write below**, **Fold**, a link or another part straight from the field.
- To remove a part, empty it and keep it.
- Each part you keep, change or remove is one **undo** step.
- A box that gains its first text grows if its content and the row do not fit, with its top left corner where it was.

**Whose words.** A part a session wrote says **Added by an agent**. Once you change it, it is yours: a session can no longer replace it. If a session changes the file while you are writing, your field stays open and the pane shows the usual [changed-file strip](#when-the-file-changes-while-you-have-it-open).

**Limits.** A part holds 4,000 characters, and a box up to 20 parts and 16,000 characters in all. The field says how many are left when fewer than 200 remain. On a full box **Write below** is off and says so.

**Images are not loaded.** An image in a box's text shows its description instead, so that opening a text never fetches anything.

The picture of the board, as a PNG or an SVG, shows the row folded, not the text.

## Styling shapes and arrows

Select one or more shapes or arrows in **Select** and a small **Properties** panel appears at the left edge of the board, under the zoom controls (or under the toolbar when the toolbar has wrapped onto its own row). Click an option and it applies to everything you have selected, straight away. The panel shows for any selection of shapes, even ones that take no styling: those get the Layers buttons described below. It is a floating panel, so it stays put when you pan or zoom. The groups below are for shapes; arrows take a shorter list, described under [Styling arrows](#styling-arrows).

| Group            | Options                                                 | What it changes                                                                 |
| ---------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **Color**        | Default, Accent, Green, Amber, Red, Blue, Purple, Muted | The outline, a soft tint inside the shape, and the label colour where it helps. |
| **Stroke**       | Solid, Dashed, Dotted                                   | The outline pattern.                                                            |
| **Stroke width** | Thin, Regular, Bold                                     | How heavy the outline is.                                                       |
| **Corners**      | Sharp, Round                                            | Square or rounded corners (boxes only).                                         |
| **Text size**    | Small, Medium, Large, Extra large (11 to 20 px)         | The size of the label.                                                          |
| **Align**        | Left, Center, Right                                     | Where the label sits across the shape.                                          |
| **Opacity**      | 25%, 50%, 75%, 100%                                     | How see-through the shape and its label are.                                    |
| **Motion**       | None, Flowing (box, ellipse, diamond)                   | Flowing dashes move round the outline, to mark what is in progress.             |

The first option of each group (Default, Solid, Regular, Round, Medium, Center, 100%, None) is how a shape looks before you style it.

**A moving border.** **Flowing** draws the outline in the same dashes as a flowing arrow and moves them clockwise, at the same speed. A shape with a colour keeps it; one with no colour takes the arrows' accent colour while its border moves, so the movement can be seen. The thickness, and the shape, its text, its icon and its size, do not change. The dashes take the place of the **Stroke** pattern, which comes back when you choose **None**.

**At most eight things move on a board**, so a full one stays calm: first the flowing arrows, in the order of the file, then the flowing shapes while there is room. Shapes and arrows you have not saved yet come after those already in the file. The others show the same dashes, standing still. They stand still too when your system asks for reduced motion.

**A board drawn earlier can look different**, although its file is not touched until you save. Arrows are now routed for you (except one the file gives its own routing), their labels sit in rounded tags, a long label in a box, ellipse or diamond wraps or ends in “…”, and Left and Right alignment keep the label inside the shape's text area.

**The panel only shows what every selected shape accepts.** Not every shape takes every group:

| Shape                | Takes                                                   |
| -------------------- | ------------------------------------------------------- |
| **Box**              | Everything.                                             |
| **Ellipse, diamond** | Everything except Corners.                              |
| **Text**             | Color, Text size, Align and Opacity.                    |
| **Image**            | Opacity only.                                           |
| **Card**             | Nothing: a card always draws in Harnu's own card style. |

Select a box and a text label together and you get Color, Text size, Align and Opacity, the groups both accept. Add a card to that selection and the style groups are left out of the panel, because a card accepts nothing; only Layers remains. A card on its own, or **Ctrl/⌘ + A**, shows Layers alone for the same reason. Arrows have their own, shorter list; see [Styling arrows](#styling-arrows) below.

A few things worth knowing:

- **A text label has no frame**, so its Color changes the colour of the words themselves. Default keeps the usual grey; Muted is a dimmer grey.
- **When the selected shapes disagree** about a group (one dashed, one solid), none of that group's options is highlighted. Click one and every selected shape takes it.
- **One change is one undo step.** **Ctrl/⌘ + Z** takes back the last pick, whatever it was and however many shapes it touched.
- **Colours follow the theme.** A tone is stored as a name (`green`, not a hex colour), so the same board looks right in dark and light, and switching theme keeps your selection and its resize handles.
- **Labels wrap inside their shape.** See [Long labels](#long-labels).
- **Tinted shapes are slightly see-through**, so the dot grid, or an arrow passing behind a shape, shows through the tint.
- **In a narrow pane** (under about 384 px wide) the panel folds into a single **palette** button (**Show properties**). Click it to open the panel in place and click it again to fold it away. Layers is in there too.
- **Hovering is not an edit.** Moving the pointer over shapes adds no undo step and never marks the board as having unsaved changes.

Styles are saved in the board file when you press **Save**, with the shape they belong to. A session can set the same styles when it draws or edits (see [Agent control](agent-control.md#drawing-on-a-canvas)), and it merges them into what is there, so asking it to recolour a box does not undo the dashed outline you gave it. A board with styles still opens in an older Harnu, which shows the shapes in their default look and keeps the styles if you save it there. An agent in an older build that rewrites a shape's `props` wholesale can drop them, though. Arrow styles are the exception, see [Styling arrows](#styling-arrows).

### Selecting and moving an arrow

In **Select**, click on or close to an arrow's line, or on its label. The arrow keeps its colour and width and shows a **dot on each end** instead of a box.

- **Drag a dot onto another shape** to move that end there. The shape lights up as you get close, so you do not have to let go exactly on it. The arrow keeps its label and style, and one **Ctrl/⌘ + Z** puts it back.
- **Let go anywhere that cannot take it** and the end goes back where it was: empty board, the empty part of a frame, the shape at the other end, a shape that already has this same arrow, or outside the pane. **Esc** during the drag does the same.
- **Dragging the line itself** [shapes its path](#shaping-the-path-of-an-arrow); dragging its [label](#writing-on-an-arrow-and-moving-its-text) slides it. With several arrows selected their end dots show but cannot be dragged.
- The dots are drawn over the board, so they are never part of a saved file or an exported picture.

### Styling arrows

Select an arrow in **Select** (click on the line) and the same **Properties** panel appears with these groups:

| Group      | Options                                              | What it changes                                                                         |
| ---------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Line**   | Automatic, Straight, Curve, Elbow                    | How the arrow runs. See [The line of an arrow](#the-line-of-an-arrow).                  |
| **Heads**  | None, Arrow, Outlined triangle, Circle, Diamond, Bar | What each end of the arrow looks like. See [Heads and direction](#heads-and-direction). |
| **Color**  | Default, Green, Amber, Red, Blue, Purple, Muted      | The colour of the line. Its heads take the same colour.                                 |
| **Stroke** | Solid, Dashed, Dotted                                | The line pattern. The heads are always solid.                                           |
| **Motion** | None, Flowing                                        | Flowing dashes mark the path in progress.                                               |

Flowing replaces the line pattern. The dashes stand still when your system asks for reduced motion, and at most eight things move on a board, arrows first (see [Styling shapes and arrows](#styling-shapes-and-arrows)).

A few things worth knowing:

- **There is no Accent choice for arrows**, because accent is already what an arrow looks like before you style it. Default is that accent line. When only arrows are selected, the colour buttons are drawn as short coloured lines rather than swatches, so Default (accent) and Muted look different.
- **A selected arrow shows a dot on each end**, so you can see which arrow the panel is editing. Dashed and dotted arrows are still easy to click: the whole line counts, not only the painted dashes.
- **Arrows together with shapes.** Select arrows alongside boxes, ellipses or diamonds and the panel offers only what everything selected accepts: Color (without Accent), Stroke and Motion. A pick changes the arrows and the shapes in one go. If the selection also holds shapes, the **Layers** buttons show and act on the shapes only; an arrow on its own has no Layers, because arrows always draw under shapes. Add a card and only Layers is left, as before.
- **One change is one undo step**, however many arrows and shapes it touched. Picking Default or Solid puts the arrow back exactly as it was before you styled it, and the saved file carries nothing extra for it.
- **Colours follow the theme.** An arrow's colour is stored as a name, so a green arrow is the right green in dark and light, and switching theme keeps your selection and any unsaved styling.
- **A session can do the same.** `draw_canvas` accepts a `style` on an arrow, with the same colours and line patterns (see [Agent control](agent-control.md#drawing-on-a-canvas)). It merges into what is there, so asking it to change an arrow's label does not undo the dashes you gave it.

Arrow styles are saved with the arrow when you press **Save**. **Arrow width and arrow stacking are not available:** you cannot make an arrow thicker, and arrows are never moved in front of shapes.

> **Older Harnu versions drop an arrow's extra data, and cover arrows with frames.** A board with styled arrows still opens in an older Harnu, and the arrows draw in the default accent colour. But Harnu 0.3.46 and earlier removes **all of an arrow's extra data** from the file whenever it writes the board, that is its colour and line style and any other extra data stored on the arrow. This happens both when someone presses **Save** in that version and when a session running in that version draws on the board. Shapes, shape styles, text, labels, routes and ids are kept. The first release that includes arrow styling keeps arrow styles. If a board is shared with people who have not updated, expect to restyle the arrows after one of them saves or draws on it. Frames are a separate matter: a Harnu from before frames draws one as a filled dashed box over the arrows inside it (the shapes stay on top), so those arrows stay hidden there until it is updated.

### The line of an arrow

With only arrows selected, **Line** is the first group of the panel. A choice applies to every selected arrow, in one undo step.

- **Automatic** is Harnu's own path, which goes around shapes. It is how an arrow starts.
- **Straight** runs on the line between the two shapes' centres, from outline to outline.
- **Curve** and **Elbow** leave from the middle of one side and arrive at the middle of the side that faces it. The curve bends softly; the elbow runs level and upright with rounded turns.

Straight, Curve and Elbow **avoid nothing**: they go through whatever is between the two shapes. They follow the shapes while you drag them, and choosing one never moves another arrow. The label sits in the middle of the line unless you [slid it](#writing-on-an-arrow-and-moving-its-text) somewhere else.

Press **Automatic** to give the arrow back to Harnu. It is a full reset of the path: the chosen line, a routing the file had of its own, and the place you gave the label all go. No option is highlighted on an arrow whose file gave it a routing of its own, or when the selected arrows differ.

### Shaping the path of an arrow

Select one arrow and more dots appear along its line. A **filled** dot starts something new; a **hollow** one is something you already placed. You can also drag the line itself, away from any dot.

- **Bends.** Drag a dot between two ends to add a bend there, and drag a bend to move it. Double-click a bend, or drag it back onto the straight line between its neighbours, to remove it. An arrow holds up to 20. A double-click on a filled dot has nothing to undo, so it writes on the arrow.
- **Level and upright stretches.** On an arrow drawn with square turns, a drag moves one whole stretch sideways instead. Bring it close to the next stretch the same way and the two join into one. Double-click its hollow dot to give it back.
- **Which you get.** An arrow with square turns (Elbow, or an Automatic arrow that has corners) moves stretches. A Straight or Curve arrow, and an Automatic one that is one straight or slanted line, takes bends. The panel then shows **Curve** for an arrow with bends and **Elbow** for one with moved stretches.
- **Keeping it.** Each drag is one undo step, and letting go outside the pane puts the path back. The ends stay on their shapes, and the path is saved with the board. Move both shapes together and the path goes with them. Move an end to another shape and moved stretches are dropped, while bends stay.
- **Giving it back.** **Automatic** in the panel removes every bend and moved stretch. **Straight** and **Curve** keep bends only, **Elbow** keeps stretches only. A session that lays the whole board out again removes them all.

A label stays where it was along the line, and a dot that would sit on it is drawn a little to the side. An arrow from a shape to itself cannot be shaped.

### Heads and direction

With only arrows selected, **Heads** is the second group of the panel. Its two buttons, **Start of the arrow** and **End of the arrow**, show the head each end has now. Press one and pick from **None**, **Arrow**, **Outlined triangle**, **Circle**, **Diamond** and **Bar**. An arrow starts with no head at its start and **Arrow** at its end. With several arrows selected, a choice applies to all of them in one undo step, and a button is empty when they differ. By keyboard: **Enter** opens the list, the arrow keys move in it, **Enter** or **Space** picks and **Esc** closes it.

To point one arrow the other way, select it alone and press **Reverse arrow** in the **Actions** group. It then leaves the shape it reached and reaches the one it left, each head stays with its end of the arrow, and a label you placed by hand stays on the same spot of a line that does not move. Arrows that Harnu routes are routed again, so one that now points against the flow of the board may take a way round. The button is greyed out when an arrow already goes the other way, and on an arrow that joins a shape to itself. One **Ctrl/⌘ + Z** turns it back.

### Writing on an arrow, and moving its text

**Double-click** an arrow or its label, in Select, Hand or Arrow, or select one arrow and press **Enter**. The text opens on the line, in the label's own tag, and widens as you type. A double-click a few pixels off the line counts too, and so does one on a filled dot of a selected arrow.

- **Enter** or a click elsewhere keeps the text, **Esc** throws it away. An empty text (or only spaces) removes the label, and a spot you had chosen for it goes with it.
- One line, up to 2000 characters. Each change is one undo step.
- On an arrow with no label yet, you type at the middle of the line. If Harnu would then have put the text somewhere else, for example because another line crosses there, it stays where you typed it.

**Drag a label** in Select to slide it along its own line. It never leaves the line, the arrow's ends do not move, and the arrow is not selected by it. **Esc** during the drag puts it back. The label keeps the same share of the line (say, a quarter of the way) when you move a shape or reopen the board, and other labels keep clear of it.

To give the spot back to Harnu, select that arrow alone and press **Automatic text place** in the **Actions** group at the bottom of the Properties panel. The button is greyed out when there is nothing to give back.

### Selecting what is connected

Select one shape or one arrow and press **Select connected** in the **Actions** group at the bottom of the Properties panel. It selects every shape and arrow you can reach from there along the arrows, in either direction, so a whole flow can be moved together: drag one of its shapes, and the paths you shaped by hand go with it. From an arrow it starts at both its ends.

- A frame is never selected and nothing is reached through it: an arrow to a frame is selected, what lies beyond the frame is not, and being inside a frame connects nothing. The frame stays where it is, so the bends you put in that arrow stay too when you drag the selection, and a cut or a copy leaves the arrow out of what you paste.
- The button is greyed out on a shape with no arrows, and absent when several things are selected.
- It only selects: nothing changes on the board, there is nothing to undo or save, and the view stays where it is.

### Layers

When shapes overlap, the one drawn on top is the one in front. The **Layers** group, at the bottom of the Properties panel, changes that for whatever you have selected. It has four buttons:

| Button             | What it does                                                 |
| ------------------ | ------------------------------------------------------------ |
| **Send to back**   | Puts the selection behind every other shape.                 |
| **Send backward**  | Moves the selection back past the next shape it overlaps.    |
| **Bring forward**  | Moves the selection forward past the next shape it overlaps. |
| **Bring to front** | Puts the selection in front of every other shape.            |

A few things worth knowing:

- **Forward and backward step past a shape you can see.** They skip shapes that do not overlap the selection, so one click always changes what is on screen. Two boxes that only touch along an edge do not count as overlapping.
- **Arrows always draw under shapes.** They are never restacked, and there is no layer button for them; sending a box to the back still leaves it above every arrow.
- **One move is one undo step**, also when you restack several shapes at once, and the selection keeps its own order. A move that would change nothing (the shape is already in front, or nothing overlaps it) does nothing: no undo step and no unsaved dot.
- **Stacking values are written only when they have to be.** They go into the file after you restack something, or when you add a shape to a board that already has stacking values, and then every shape gets one. A board without any stacking values that you only move, resize, rename or restyle is saved with no new keys.
- **A session can do the same.** `draw_canvas` accepts a `zIndex` on a node; see [Agent control](agent-control.md#drawing-on-a-canvas).
- **Older Harnu versions keep the order.** A restacked board opens in an older Harnu with the same look. A shape drawn there on such a board has no stacking value and shows up near the bottom after you reload it; restack it here to fix that.

## Images

Paste a screenshot (**Ctrl/⌘ + V**) or drag an image file onto the board and it becomes an image node. Both gestures do exactly the same thing. Copying shapes that hold images is covered in [Copy, cut and paste](#copy-cut-and-paste).

**The picture is not stored inside the canvas file.** Harnu copies the bytes into an `assets/` folder next to the canvas and the board keeps a short pointer — `assets/board-1.png`. That matters more than it sounds: the whole canvas file is rewritten every time you save, so a screenshot living inside it would be re-written, in full, on every save. A few real screenshots would make the file too big to open at all.

A few consequences worth knowing:

- **The image file is written the moment you paste**, before you save. It has to be — the picture only exists in the clipboard for that instant. The _node_ is still unsaved work like anything else, so if you never save, you are left with an unused file in a gitignored folder. Harnu does not delete it, on purpose: deleting a file you could still undo your way back to is worse than a few stale bytes.
- **Names are Harnu's, not yours.** The copy is called `<canvas>-<n>.<ext>` (spaces and punctuation in the board's name become dashes), and a second paste never overwrites the first.
- **Six images per paste, 2 MB each.** Over either limit, the whole paste is refused rather than partly done — nothing is written.
- **A dropped or pasted file that isn't an image is ignored.**
- An image node whose file is missing shows a dashed placeholder with its name rather than a broken picture.

## When the agent draws

Ask a session for a picture — an architecture map, a flow, a plan in boxes, a mockup — and it draws it here instead of into the transcript. What lands on the board is **editable**: move a box, rename it, wire two together, delete the ones that are wrong, then Save. The full agent-side story is in [Agent control](agent-control.md#drawing-on-a-canvas); what matters at this end is what you will see.

**It knows how to draw one.** Sessions get the bundled [`canvas` skill](bundled-skills.md#canvas-is-on-by-default), on by default: which kind of board fits your question, one idea per board, short names, one meaning per colour, and how to judge the result.

**It looks at its own drawing.** After each drawing call the session gets a picture of the board, drawn off screen the way your pane draws it, plus a list of what is wrong with it: a label cut short (or a card too small for its text), two boxes on top of each other, an arrow through a box or reading backwards, text too small to read. It fixes what it can, in a few tries, and tells you what is left. It can zoom in on part of a large board, and look again after you change and save one. The picture holds the canvas and nothing else from the window, and no image file is written. With no Harnu window to draw it, the board is still saved and the session is told it could not look.

**Placing.** A session sends what the boxes are and what connects them, and Harnu sizes and places them. A short flow reads left to right in one row; a longer one goes top to bottom; a very long one wraps into rows, like lines of text. The steps of a framed phase stay together. When a session later adds a step to a board you already have, Harnu puts it next to the step it connects to and moves only what is in the way, so your arrangement stays. A session can also lay the whole board out again, which does move your boxes; ask for it when you want a tidy-up.

**Shapes.** A session can draw boxes, ellipses and diamonds (a flow's decisions are natural diamonds), plus frames, text labels, cards and images. They are the same shapes the toolbar gives you, so anything it draws can be moved, resized and renamed like something you drew yourself.

**Screenshots and generated images.** A session can put a PNG or SVG it produced onto the board as an image node. The bytes are copied into `assets/` next to the canvas exactly like one you paste yourself, and the board keeps only the short pointer — so a board full of screenshots is still a small, fast file.

**Cards.** Some things are not a box with a word in it. A session can also place a **card**: a titled panel with an optional subtitle, a status pill and a paragraph of body text. It is a real piece of Harnu's interface sitting on the board — it uses the app's own type and colours, and it recolours with the rest of the app when you switch theme, because it is drawn by Harnu rather than pasted in as a picture.

A card is a good fit for a deliverable summary, a screen in a flow, or a decision with a state attached to it. The status word is yours to choose; Harnu tints the pill when it recognises the word — green for _done_ / _ready_ / _shipped_ / _ok_ / _passed_, amber for _wip_ / _in progress_ / _review_ / _pending_, red for _blocked_ / _failed_ / _error_ — and leaves it plain grey for anything else. An unfamiliar word is shown as written, never dropped.

**The agent writes a card's contents, never its markup.** What a session can put in the file is a shape _name_ and plain text fields; how that draws is Harnu's code, not the session's. There is deliberately no way for a session to hand Harnu a piece of HTML to render — so a card can never do anything other than be a card, whatever the text inside it says.

A card behaves like every other node: drag it, resize it, connect it, delete it, undo it. Double-clicking renames it, and the name you type becomes its title if the session did not set one.

## Saving

Nothing you draw touches the file until you press **Save** (the disk icon in the header, or **Ctrl/⌘ + S**). While you have unsaved work, an accent-coloured **•** sits next to the filename and the Save button lights up.

Because nothing is written until you save:

- **Closing a canvas with unsaved edits does not close it.** You get a toast saying there are unsaved edits, with a **Discard** action. Only pressing Discard actually closes the pane. Reload and re-targeting the pane go through the same guard.
- **An agent reading the file sees the last thing you saved**, never your work in progress. That is deliberate — an unsaved edit is not a decision yet.

Saving also keeps any extra data stored inside an arrow's `props`. If an arrow in the file carries such data (styling, for example), opening the board, editing something else and saving writes it back untouched, rather than quietly dropping it. Extra data anywhere else on an arrow is not kept. An arrow you delete, save, and then bring back with undo and save again keeps its label, its routing and that extra data. That only holds in a Harnu version that knows about arrow styles: Harnu 0.3.46 and earlier drops all of an arrow's extra data (its style and any other extra data stored on it) whenever it writes the board, on a Save and when a session running in that version draws on it. Shapes, shape styles, text, labels, routes and ids survive. The first release that includes arrow styling keeps arrow styles.

If a save is refused, the pane says why and **the file on disk is left exactly as it was** — your work is still in front of you, nothing was half-written. The usual reason is something the board cannot represent; see the refusal table below.

## Saving a picture of the board

The **Export board** button in the pane's header (next to Reload) turns the board into a picture you can put in a document or a message:

- **Copy image** puts the picture on your clipboard.
- **Save PNG…** opens your system's save dialog and proposes the board's name.
- **Save animated SVG…** does the same and writes an SVG, a picture that stays sharp at any size and whose moving arrows and borders keep moving.

The picture is the whole board as you see it, **unsaved edits included**, in your current theme on a solid background. The toolbar, your selection, the connection dots and the grid are left out, and your zoom and scroll position do not matter. A PNG has 2 pixels per board unit; a very large board gets less, so that neither side passes 8192 pixels. An SVG is the board's own size and can be scaled freely. Exporting does not save the board and does not change its file.

A toast says when it worked, or why it did not. The button is greyed out while the board is empty.

### The animated SVG

The file needs nothing else: your pictures are inside it, and it runs no script and links to nothing. Each picture is drawn again for the file, so what a camera or an editor wrote inside it (where it was taken, a folder on your computer) is left behind; a GIF becomes a still picture, and the file can be larger than with the originals. The arrows and borders that move on the board (at most eight, the same ones) move in the file, and stand still for a reader who asked their system for reduced motion. The PNG shows their dashes standing still.

- **Where it moves:** anywhere a browser shows it, as an image in a web page or opened by itself. An editor, a viewer or a chat that only draws SVG may show a still picture, or none.
- **Text:** every label, subtitle, frame name and arrow label keeps the width it had on your screen, even on a computer with another font.
- **Mockup cards need a browser.** A card's text is web content inside the SVG: a program that is not a browser may leave it out. With a wider font the card's text wraps again inside the card, and a long title is cut with an ellipsis.

A session can write the same PNG or SVG with `export_canvas`, from the last **saved** board: next to the board in an `exports/` folder, or at a path inside the project folder that it chooses. An earlier file at that path is replaced.

## When the file changes while you have it open

Harnu watches the file. What happens next depends on whether you have unsaved edits:

- **No unsaved edits** — the board redraws itself immediately and your view does not move. This is the common case, and it is what you see when a session changes the board while you have it open: there is nothing to reload, and your next Save keeps the session's change.
- **Unsaved edits** — the pane **does not** touch your work. A warning strip replaces the filename: _This canvas changed on disk._ with a **Reload** action. Reload discards your edits (it asks first); ignoring it and pressing **Save** instead writes your version over whatever changed, and that is the point of telling you.

The same holds while a pane is still opening: it starts reading only once Harnu is watching the file, so a session's write in that moment shows up in the pane (or as the strip) instead of being lost. If the watch is not ready within about 3 seconds, the pane opens anyway rather than leave you waiting, and Harnu checks the file again once the watch is ready: a write that landed in between still shows up. That fallback has limits:

- If the watch is still not ready after a minute, Harnu stops checking. Until you reopen the pane, it can miss writes made from outside it.
- If a session writes and you press **Save** before the late watch is ready, your Save wins and the session's change is overwritten (last writer wins).
- If your system refuses to watch the file (for example, Linux has run out of file watches), Harnu can treat the watch as ready when it is not, and the pane can miss writes made from outside it.

Your own Save never triggers either case on the pane that made it. If the **same file is open in two panes**, the pane you saved from stays quiet, but the other pane treats your Save like any other change: it redraws (no unsaved edits) or shows the strip (unsaved edits). So the other pane's next Save does not silently write over yours. If that pane had unsaved edits and you press **Save** there anyway, over the warning strip, its version overwrites your other pane's Save: that is the same choice as saving over any change, and the strip is there to warn you.

Narrow windows exist. Harnu hears about a write only after the file settles, roughly 100–250 ms later, and a Save made in that fraction of a second wins:

- If you press **Save** before the pane has heard about a session's write, your Save wins and the session's change is overwritten.
- If you save in one pane and then in the other within that window, the later Save wins, and the first pane redraws to show it.

This is the same last-writer-wins rule as saving over the warning strip. The panes and the file agree afterwards.

Every node and edge records whether **you** or **the agent** created it, and that record is written the moment you draw the thing. Copying an agent's box makes the copy yours; moving or renaming an agent's box does not — the stamp says who first put it there, not who touched it last.

Themes apply live: switch theme with a canvas open and it recolours in place. Nothing reloads, the view does not move, your selection stays, and unsaved edits are kept.

## When it can't open a file

The pane refuses rather than guessing, and says which of these it is:

| What you see                                 | What happened                                                                                                                                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| _This canvas file isn't valid_               | The JSON is malformed, or the board breaks a rule (an arrow pointing at a node that isn't there, two things sharing an id, a node with no `origin`). |
| _Couldn't save this canvas_                  | The save was refused. The file on disk is untouched.                                                                                                 |
| _This canvas was written by a newer version_ | The file's schema version is one this build doesn't know. It is refused, never half-read.                                                            |
| _This file is outside Harnu's known folders_ | The path isn't inside a folder Harnu tracks.                                                                                                         |
| _This canvas is too large to open_           | Over 2 MB, or over 2,000 nodes or edges.                                                                                                             |
| _Canvas file not found_                      | The file was moved or deleted.                                                                                                                       |

## A box's links

A box can link to a roadmap card, a file of the project, a pull request or a web page. Each link is a small chip in the row along the bottom of the box: its glyph says which kind it is, and holding the pointer over it shows the whole reference. An exported SVG holds only what is drawn: a chip's name there, never the whole address or path.

**Adding.** Select one box and press **Links** in the Properties panel. Type in the field:

- a card's id or words of its title;
- words of a file's path (files that git ignores are not offered, except those under `.harnu/out`);
- `#743` for a pull request of this project, or its address on GitHub;
- the address of a web page, `http` or `https`.

The arrow keys move through the results and **Enter** or a click adds one. **Remove** beside a link takes it off. Each link you add or remove is one **undo** step. A box that gains its first row grows if its content and the row do not fit.

**Opening.** Press a chip, in **Select** or **Hand**. A drag that starts on a chip moves the box and opens nothing.

| Link         | What opens                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| Card         | Its detail, on the project's roadmap board.                                                               |
| File         | The file, in the viewer; a canvas board, in a canvas pane.                                                |
| Pull request | Its card on the PR Stack, when the stack lists it as open; otherwise its page on GitHub, in your browser. |
| Web page     | A browser pane of the board's folder.                                                                     |

A board can stand in another repository than the folder you opened it from (a worktree of the same repository is the same project). There a card opens nothing and says that it is in another project, and a pull request opens its GitHub page.

**When a box is short of room.** Only whole chips are drawn. The others are counted in **+n**; press it to see the whole list under the box, and open or remove any of them there. A box holds up to 12 links.

**How the work is going.** The chip of a card or a pull request has a small mark on its glyph, a dot or a **×**. Holding the pointer over the chip says the state in words, and the **Links** list (also from **+n**) writes it beside each link.

| Mark          | Card                              | Pull request                    |
| ------------- | --------------------------------- | ------------------------------- |
| Faint         | Backlog                           |                                 |
| Grey          | Ready                             | Draft                           |
| Accent colour | In Progress                       | Merged                          |
| Amber         | Review                            |                                 |
| Green         | Done                              | Open                            |
| Red ×         |                                   | Draft or open, checks failing   |
| Faint ×       |                                   | Closed without being merged     |
| Ring          | Not on the board (archived, gone) | Status not known (not yet read) |

The states follow a card as it moves and a pull request as it changes, while the board is on screen; a board in a hidden tab or a hidden window asks for nothing and catches up when you come back. Harnu reads pull requests once for all its screens, about once a minute (every five while your GitHub budget runs low). A board on screen that links a pull request takes part in that read: any number of links, boards and worktrees of one project cost that one read, and a read of theirs that fails is not tried again sooner than a good one. A read that failed for another screen (the PR stack, Review or an automation, for example) is not counted, so `read_canvas`, or a board just opened, may try once more after it. A pull request reads **Status not known** until it has been read, for one older than the newest the project keeps at hand (up to 200 open ones and the last 100 of any state), and when GitHub cannot be reached before anything was read. A state is never written into the board file, never marks the board as changed, and is in no picture or export.

**What a link cannot do.** Anyone who can write the board file can put a link in it, a session included, so Harnu checks each one when you press it. A file link opens only a file inside the board's project, never one under `.git`, also when a symbolic link points out of it. A page address must be `http` or `https`, without a user name or a password. A link that fails these checks, or names a card or a file that is no longer there, shows a message and opens nothing. Opening a board loads no page and no file.

## A box's planned model

A box can say which model, and how much effort, the step it stands for is meant to run with. It is a plan: nothing starts a session, writes a card or changes a default.

Select one box or several and press **Model** in the Properties panel. The list has the same models and efforts as the roadmap board and a folder's startup dialog. Press one to set it on every selected box, and press it again to take it away. The list stays open, so you can choose both; each press is one **undo** step. When the selected boxes differ, nothing is marked as chosen.

The words stand at the right end of the row along the bottom of the box ("sonnet · high"), and the box grows to fit them. In a box made narrower by hand the link chips give way into **+n** first, then the words are cut. Holding the pointer over them shows the whole text. Pictures and exports show the words as the board does.

What you choose or take away is yours: a session can no longer change that box's planned model. Take both away and a session may set one again. A model a session wrote that is not in the list is shown as it is written.

## What is not built yet

- **There is one kind of card, and you cannot make new kinds yourself.** The card described above is the only component node Harnu ships; adding another is a code change, not a setting. That is the trade for the guarantee that no session can define how something on your board draws.
- **Only boxes take a subtitle, an icon, a text, links and a planned model**, and only the 30 icons in the list.
- **A planned model starts nothing.** You cannot start a session from a box, and the model is not written to a roadmap card.
- **A link in a PNG or an SVG of the board cannot be pressed**, and shows no state.
- **You cannot draw a frame by hand**, and there is no button that lays the board out: only a session's drawing call does that.
- **A very wide framed phase can read oddly.** A frame wider than a row folds onto a second line, and when two such phases run side by side an arrow from one to the other can point back.
- **You cannot edit a card's fields in the pane.** Renaming sets its title; the subtitle, status and body come from the file — edit it directly, or ask the session that drew it.
- **Unused images are never cleaned up.** Delete an image node, or paste one and never save, and its file stays in `assets/`. Under `.harnu/out/canvas/` — the default board — that folder is gitignored, so it costs you nothing but disk. Under `docs/canvas/` it is **not**: that is a tracked path, so its `assets/` is tracked too, and stale binaries there will follow you into a commit unless you delete them.
- **Arrows cannot float free.** An arrow always joins two shapes; there is no way to draw one that starts or ends on empty board.
- **A small set of shapes.** Boxes, ellipses, diamonds and text labels; there are no other outlines (triangles, cylinders, and so on) yet.
- **The Eraser hits diamonds and ellipses as rectangles.** A press or stroke in the empty corner just outside the outline still counts as the shape.
- **Arrows have no width of their own.** You choose an arrow's line, its heads, its colour, its pattern and its motion; there is no Accent colour (it is already the default), and a head takes the colour of its line. Arrows cannot be restacked either, so they always draw under shapes.
- **A node kind Harnu doesn't know** — a component from a _newer_ build than yours — renders as a dashed box, so an unfamiliar board still opens instead of failing. You can move and delete it, and saving keeps it the kind it was, so opening it in the newer build shows it properly again.
