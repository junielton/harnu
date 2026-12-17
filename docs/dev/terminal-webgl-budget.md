# The WebGL context budget of the tab-group layout (S-7, AC-35)

What the typing-path spec's S-7 asked (`docs/specs/2026-12-09-typing-path/spec.md`): on the build that hides
terminals (S-5) and draws visible helper shells with WebGL within a cap of 14 contexts (S-6), how many terminals
can the tab-group layout show at once, what happens to the WebGL contexts then, and what a reveal costs the
renderer. `scripts/dev/webgl-budget.mjs` measures it; this page is the record. It changes no app code.

**Measured commit `3dafc3025`** (branch `perf/typing-path-s7-webgl-budget`, cut from
`perf/typing-path-s6-webgl-shells`; the build is that commit, nothing else), Harnu 0.3.49, packaged,
`is.dev=false`, built with `VITE_HARNU_ECHO_PROBE=1 npm run build:unpack` (the probe build is what marks reveals).
Machine: 20 x i5-14600KF, 63 GiB, Linux 7.0.0-48, in use by other work. Display: a virtual KWin output
(`kwin_wayland --virtual`), drawn by the real GPU (GL renderer: ANGLE on an NVIDIA GeForce RTX 5070), so no window
appeared on the operator's screen. Window 2560x1440. App and script ran under `nice -n 19`. Taken on 2026-12-17.

## Verdicts, one line per point

| Point                                            | Verdict                                                                                                                                                                                                                                                                    |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Most terminals shown at once, live contexts then | **64 terminals** (an 8 x 8 grid of 282 x 173 px groups, then the layout refuses the 65th split) with **14 live contexts**, 14 drawing with WebGL and 50 with DOM. At the 16 terminals where the spec stops the run: 14 live contexts, 14 WebGL, 2 DOM, in 4 of 4 runs.     |
| Context-loss fallbacks                           | **None**: 0 losses in 4 of 4 runs at 16 terminals and in the run at 64, no console message about a context. Every terminal on DOM was refused by the cap of 14 (the cap working), not dropped by the browser. The detector fires on a planted loss (below). **No action.** |
| Busiest single renderer task during a reveal     | **174 ms** (122, 174 and 122 ms over the three clean runs; 25 of 45 reveals had a task of 50 ms or more). A reveal's busiest task is over the 50 ms limit (P1). **Follow-up card: "to be created"** (text under "Cards to create").                                        |
| `vim`, hidden then revealed, against a fresh one | **No difference**: 80 of 1,447,040 pixels (0.0055 %, the limit is 0.1 %) in 3 of 3 runs, all inside the 8 x 15 px cursor cell (the revealed terminal holds the focus, the reference does not). The same after the terminal settles. **No action.**                         |

The cap against the layout's maximum, kept apart from context loss:

- The cap (`MAX_GPU_CONTEXTS`, `src/renderer/src/lib/terminal-gpu-renderer.ts:22`) is 14. The layout's maximum on this
  window, 64 terminals, is 4.6 times that, and the spec's 16 is 2 over it.
- At 16 terminals 14 draw with WebGL and 2 with DOM; at 64, 14 and 50. The first 14 terminals to ask hold the
  contexts; the others stay on DOM (the grid of a DOM terminal is 63 columns where a WebGL one fits 71, see
  `perf-suite.md`).
- A DOM terminal at the cap is **the cap working**: the live count never passed 14 (the browser's count, from every
  context the page created that is not lost, and the count of canvases in the page agree at every step), no
  `webglcontextlost` event reached a canvas that was in the document, and the console held nothing about contexts.
  A **real context loss** would show as one of those events or a Chromium "Too many active WebGL contexts" line, and
  there were none.
- One consequence that is not a loss: at the cap the terminal being revealed draws with DOM. A context handed back
  by the shell that was hidden goes to a terminal already waiting for room (`offerRoom`, `terminal-gpu-renderer.ts`),
  so in 45 of 45 reveals at 16 terminals the revealed terminal was on DOM at the frame and half a second later.

## What was run

```bash
VITE_HARNU_ECHO_PROBE=1 nice -n 19 npm run build:unpack
```

The script refuses to run unless `DISPLAY` is unset and `WAYLAND_DISPLAY` is `wayland-probe` (exit 3), so it cannot
open a window on the real screen. `xvfb-run` is never used: on a Wayland session it leaks windows. The contained
display is the one `perf-suite.md` names. KWin takes one program, so the arguments go through an environment
variable:

```bash
# inner.sh: runs inside the contained session
unset DISPLAY
export WAYLAND_DISPLAY=wayland-probe
cd <the worktree>
nice -n 19 node scripts/dev/webgl-budget.mjs $WB_ARGS > "$WB_OUT" 2>&1

# the command
WB_OUT=run.out WB_ARGS="--stages layout,vim" dbus-run-session -- kwin_wayland --virtual --width 2560 --height 1440 \
  --no-lockscreen --no-global-shortcuts --socket wayland-probe --exit-with-session ./inner.sh
```

The script starts the build as a second instance with its own HOME and user data dir and `--inspect` only
(`--remote-debugging-port` would force dev mode and turn the GPU off), and reaches the page through
`webContents.debugger`, as `echo-latency-live.mjs` does. It records `is.dev=false`, the GL renderer and the live
context count, and fails the run if there is none.

**Opening the layout.** The first terminal is a folder terminal (`sessions.createFolderTerminal`). Each next one is
the tab strip's split button on the largest group (`[data-tab-split]` in `TabStrip.vue`, a real mouse click through
`Input.dispatchMouseEvent`, which calls `onSplit` in `TabGroup.vue` and so `splitGroupOnScreen` in `tab-sync.ts`,
the function that refuses a half under 280 x 160 px), then the `+` menu's new shell action
(`helpers.addShellHelper`, `addShell` in `App.vue`), which opens its tab in the new, active group. Shift splits
down; when a side refuses the script tries the other, then the next largest group, and stops when none splits.

**Counting contexts.** `terminal-gpu-renderer.ts` keeps its count in a module variable (`liveContexts`, line 63)
whose only reader, `liveGpuContextCount`, is a test seam the page cannot reach. So the script wraps
`HTMLCanvasElement.getContext` before any terminal exists and remembers every `webgl2` context weakly: a context is
live while it is not lost, which is the count Chromium holds against its own limit and includes one a terminal
dropped without handing it back. It also counts the canvases in the document that hold a live context (the terminals
that draw with WebGL), and listens for `webglcontextlost` in the capture phase on `window`: an event that arrives
there came from a canvas still in the document. A context a terminal hands back on purpose is lost after its canvas
is gone, so it does not arrive.

**A reveal.** Two helper shells print behind each other in one tab group, at the maximum layout. Before each reveal
main's copy of the hidden PTY must show output kept from the window and none delivered (`hiddenOk`; a reveal
without it is reported INVALID). A real click on the hidden one's tab shows it. The window runs from just before the
click to the second animation frame after the probe's `harnu-reveal:<ptyId>:applied` mark (the first frame after the
answer is written); the busiest task is the longest Long Tasks API entry that overlaps it. A second reading, a timer
asking to run every 4 ms, records the longest gap: the API reports nothing under 50 ms, so the timer shows what
happens below it. Three series of 5 reveals each: a group whose terminal is on WebGL with the shells printing a line
every 50 ms, a group whose terminal is on DOM the same way, and the WebGL group again with each shell running
`tests/fixtures/stream-output.mjs` (800 KiB/s).

**`vim`.** A fresh app instance. Two groups of the same size (1064 x 1360 px terminals, both on WebGL). One runs
`vim -u NONE -N -n -i NONE -c 'set number ruler laststatus=2' reveal.txt` (160 lines) in a shell hidden behind the
folder terminal, is sent two pages down and five lines (while hidden: its output was kept from the window and none
delivered), and is shown by a click on its tab. The other runs the same on the same file and keys and is on screen
throughout. An element screenshot of each (`Page.captureScreenshot`, clipped to `.xterm-screen`) is taken at the
second frame after the applied mark and again a second later, and compared pixel by pixel in the page, exact RGBA.
Toasts are dismissed first (see "What the planted failures found").

## The runs

Three clean full runs (`--stages layout,vim`), one after the other, 5 reveals in each of three series. The load
average (1 minute) is at the start of the layout stage; the flips ran at the loads in the next column, and the `vim`
stage's load follows.

| run | load at start | load over the 15 reveals | live contexts at 16 (WebGL / DOM) | losses | busiest task, WebGL group, 20 lines/s | DOM group, 20 lines/s | WebGL group, 800 KiB/s | busiest of the run | reveals at 50 ms or more | `vim` load / pixels differing |
| --- | ------------- | ------------------------ | --------------------------------- | ------ | ------------------------------------- | --------------------- | ---------------------- | ------------------ | ------------------------ | ----------------------------- |
| 2   | 8.84          | 5.97 to 7.69             | 14 (14 / 2)                       | 0      | 122.0 ms (3 of 5)                     | 56.0 ms (1 of 5)      | 76.0 ms (2 of 5)       | 122.0 ms           | 6 of 15                  | 6.73 / 80 (0.0055 %)          |
| 3   | 7.98          | 7.18 to 8.16             | 14 (14 / 2)                       | 0      | 174.0 ms (5 of 5)                     | 98.0 ms (4 of 5)      | 170.0 ms (3 of 5)      | 174.0 ms           | 12 of 15                 | 7.81 / 80 (0.0055 %)          |
| 4   | 7.36          | 6.63 to 7.31             | 14 (14 / 2)                       | 0      | 122.0 ms (2 of 5)                     | 110.0 ms (3 of 5)     | 57.0 ms (2 of 5)       | 122.0 ms           | 7 of 15                  | 7.99 / 80 (0.0055 %)          |

Click to the first frame after the answer: 118.9 to 579.6 ms (WebGL group, 20 lines/s), 121.3 to 355.6 ms (DOM
group), 402.8 to 1084.1 ms (800 KiB/s: the answer waits for the stream). The longest 4 ms-timer gap was 192.6,
271.9 and 209.1 ms in the three runs. The contexts at every step of the fill were the same in all runs: 2 live
after the second terminal, one more each time to 14 at the 14th, and 14 at the 15th and 16th (18 contexts created
over the run, because a split re-mounts a terminal and its context is handed back and taken again).

Other runs, listed and not used for the verdicts:

- **Run 1** (the script as first written): the two 20 lines/s series gave 245.0 ms (WebGL group) and 111.0 ms
  (DOM); its third series failed because the script asked to reveal a terminal that was already showing (an odd
  number of reveals in the series before it), so it measured nothing and the run ended `INVALID`. The script now
  reveals whichever of the pair is hidden.
- **Control, 4 terminals** (`--max-terminals 4`, load 7.5 to 8.9, all four on WebGL, so no cap and no DOM): the
  busiest task was 73.0 ms (20 lines/s, 4 of 5 at 50 ms or more) and 77.0 ms (800 KiB/s, 4 of 5). The long task is
  not caused by the cap or by the DOM fallback.
- **The layout's maximum** (`--max-terminals 80 --no-reveal`, load 7.3): 64 terminals, 14 live contexts, 14 WebGL
  and 50 DOM, no loss, 20 contexts created in all. Filling it took 295 s, against 12 s for 16: with 50 DOM
  terminals each new shell was slow to appear.
- Two profiled runs (below) and the runs made while writing the script.

## Where a reveal's time goes

One CPU profile of the renderer's main thread over the two 20 lines/s series of one run (`--profile`, 12 reveals;
sampling slows the app, so none of its timings is quoted). The script's own polling (`getBoundingClientRect`,
`focus`, `blur`) is in it, so read the order, not the milliseconds.

| layout       | self time of the busiest functions (ms)                                                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 16 terminals | `WidthCache._measure` (xterm's DOM renderer) 1367, `getBoundingClientRect` 769, `measureCells` 715, `focus` 426, `getShaderParameter` 336, `replaceChildren` 330, `readCandidates` 298 |
| 4 terminals  | `getShaderParameter` 219, `measureCells` 142, `getContext` 118, `focus` 107, `_measure` 106, `_updateModel` 71                                                                         |

At 16 terminals the revealed terminal is on DOM and pays the cell measurement again: the theme reassignment in
`HelperPane.vue:303` makes xterm's DOM renderer, rebuilt off the page when the shell handed its context back,
measure its cells, and `HelperPane.vue:309` falls back to the span probe `measureCells` (`terminalMetrics.ts:107`).
These are the two costs `perf-suite.md` ("Delta 1: what hidden to shown costs") found in a layout flip. At 4
terminals the revealed terminal takes a WebGL context, and creating it (shader compile, `getContext`) is the
largest share. Both ways give a task of 50 ms or more.

## What the planted failures found

A measurement script is proven by making it fail first. Each was run before the real runs:

- **`--cap 5 --stages layout --max-terminals 8 --no-reveal`** (a context count it must not exceed, set below the
  real 8). It printed `8 live WebGL contexts at the maximum layout, over the bound of 5`, the same for the 8
  terminals holding a context and for the count reached during the fill, and exited 1.
- **`--stages vim --vim-reference other`** (the reference terminal opens a different file). It printed `34247 of
1447040 pixels differ (2.3667 %), within [0, 2, 847, 1338]` for the first frame and the same after settling, and
  exited 1.
- **`--plant-loss`** (the browser is made to take back the context of one terminal at 6 terminals). It printed `1
events on canvases in the document, 1 lost contexts in the document`, the console line `webglcontextlost event
received`, 5 terminals on WebGL and 1 on DOM, `TRIPPED: a context-loss fallback at the maximum layout`, and exited 1.

Real failures of the script found by looking at what it printed, and fixed before the runs above: a sticky toast
("Harnu now loads the Harnu mod") sat over the reference terminal and made the first real `vim` comparison read
2.6182 % (seen on the PNGs; the script now dismisses toasts through the app's own `dismissToast`); the first
reveal run asked for a reveal of a terminal that was already showing; the second series started no printer in its
shells and was reported `NOT HIDDEN`; the app's `/proc/<pid>/environ` showed none of the variables, so the display check reads
`process.env` in main instead.

## What the numbers do not say

- One machine, one session of use (load 6 to 9 while the runs went), one window size. The count of 64 is this
  window's: a smaller window holds fewer.
- The 16 terminals of the layout run are idle shells (`bash --norc`). The context budget does not depend on what
  they print; the reveals do, so they ran with two printers.
- The Long Tasks API only reports 50 ms or more: "none" means under 50 ms, not zero. A reveal with no reported
  task still showed a 4 ms-timer gap of 55 to 99 ms (the 20 such reveals of the three runs), so the renderer was busy
  for part of it.
- The window starts at the click, which is a few milliseconds before the app sees it, and a long task that began
  before it and overlaps it is counted in full.
- The `vim` check ran with both terminals on WebGL (below the cap). Past the cap a revealed terminal draws with
  DOM, which this check did not compare. Only the cursor cell differed, because the revealed terminal holds the
  focus; a blinking cursor in the other phase would change the same cell.
- The CPU profile is one per layout.

## Findings (app code, not fixed here)

- `src/renderer/src/components/HelperPane.vue:303` and `:309`, with `src/renderer/src/lib/terminalMetrics.ts:107`:
  a reveal of a terminal that is on DOM measures its cells again (about 1.4 s of `_measure` and 0.7 s of
  `measureCells` over 12 reveals in the profile). The same cost `perf-suite.md` found for a layout flip.
- `src/renderer/src/lib/terminal-gpu-renderer.ts:22`, `offerRoom`: the context a hidden shell hands back goes to a
  terminal already waiting, so at the cap the shell the operator reveals draws with DOM while a DOM terminal elsewhere
  gets WebGL. The cap is a count, not a ranking by who is looked at (as `perf-suite.md` says for typing).
- `src/renderer/src/lib/terminal-gpu-renderer.ts:63`: the context count has no reader outside tests, so a live
  script has to rebuild it from `getContext`. A read-only `window` probe in the probe build would remove the wrapper.

## Cards to create

The orchestrator creates these; the verdict line above names the first as "to be created".

1. **Title:** A reveal of a hidden terminal holds the renderer for 50 ms or more (S-7, AC-35).
   **Body:** On the S-6 build (`3dafc3025`) with 16 terminals on screen (14 WebGL, 2 DOM), clicking the tab of a
   hidden helper shell gave a Long Tasks API entry of 50 ms or more in 25 of 45 reveals; the busiest task was 122,
   174 and 122 ms in three runs (load 6 to 9). The same reveal in a 4-terminal layout, all on WebGL, gave 61 to 77 ms
   in 8 of 10, so it is not only the cap. A profile shows, at 16, the DOM renderer's cell measurement
   (`HelperPane.vue:303`, `:309`, `terminalMetrics.ts:107`) and, at 4, WebGL context creation. P1 allows 50 ms.
   Acceptance: with `scripts/dev/webgl-budget.mjs` on the contained display, the busiest task of a reveal at 16
   terminals is under 50 ms in 3 of 3 runs, with the `vim` comparison still under 0.1 %. Record:
   `docs/dev/terminal-webgl-budget.md`.

No card for context loss (none happened) or for the `vim` screenshots (no difference).
