---
status: approved
date: 2026-12-21
tier: large
---

# Dot grid wave while a session boots

> **Superseded (2026-12-21)** by [Boot light](../2026-12-21-boot-light/spec.md): the dot wave it describes was removed
> before it was released, and is kept here as history.

## Problem

Clicking a session that has no running process leaves its pane blank until the CLI draws. Two gaps add up: Harnu
prepares the terminal (font load, measuring, `ptyCreate`), then the process starts and prints nothing for a while. The
operator reports 0.5 to 1.5 s of empty background (their estimate; Harnu's own share was not measured), with nothing to
say that something is happening.

What the code does today (`src/renderer/src/lib/session-host.ts`):

- `showInHost` calls `createLiveTerminal` when a session has no live terminal. That function opens an empty xterm in the
  pane, then awaits the font and `window.api.ptyCreate`.
- `wireLiveTerminal` subscribes `window.api.onPtyData`. Its first call is the first byte the process prints.
- A session that already has a live terminal is moved into the pane, already drawn. It has no blank period.

Measured on Linux on 2026-12-21, in a 120 by 40 PTY, without Harnu: three cold starts of `claude` gave the first byte at 109 to 122 ms and the first
visible text 0 to 66 ms after it; three `claude --resume --fork-session` runs on a 19 MB transcript gave 106 to 113 ms
and 0 to 107 ms. An interactive `zsh` printed its first byte at 28 ms. So the first byte is close enough to the first paint: 107 ms into the fade the backdrop still covers 98% of the pane.
That holds for the CLI version measured; if a later one paints much later, the fade shows an empty terminal, as today.
A plain shell has no blank period worth covering. On a fast start the wave is mostly seen leaving: it is up for the boot, however short, plus the fade, and the CLI
reaches half opacity 350 ms after its first byte. That cost is known: the operator chose 700 ms after trying a 0.15 s
boot in the mockup (D-3).

Words used below: a **pane** is one `TerminalPane`, registered with `session-host.ts` as a **host**. A host is
**covered** (its existing `covered` prop) when another view sits over it. The **wave** is the dots plus their backdrop. A **live terminal** is a session's xterm and process pair that Harnu
keeps while the session is off screen. A **re-adopted** process is one that kept running through a window reload. A
**refused** session is a cloud session with nothing on this machine to resume (`isSpawnRefused`).

Request atoms:

- R-1 Show something in the blank pane while a session loads.
- R-2 It moves, so the pane feels alive instead of blank.
- R-3 It is the dot grid wave from the mockup rounds: a grid of dots whose size ripples outward from the centre.
- R-4 It is on screen as soon as the terminal opens, with no entry delay.
- R-5 It leaves with a fade out. No jumps and no hard cut to the CLI.
- R-6 The fade starts at the first byte.
- R-7 No provider logo or mascot, only the dots.
- R-8 No text.
- R-9 The dots use the colour of the Harnu theme.

## Goals

- G-1 A session that has to start a process shows the wave from the first frame until its first output, then the wave
  fades into the CLI.
- G-2 The wave never gets in the way: it takes no clicks, no focus and no keys, and it never delays the process.

**Non-goals:**

- NG-1 No provider logo, mascot or per-provider colour (R-7, R-9).
- NG-2 No text, progress bar, percentage or tip (R-8).
- NG-3 No wave on a plain shell: a folder terminal or a terminal tab. A shell prints in about 28 ms, so the wave would
  only hide a prompt that is already there (R-1).
- NG-4 No wave when Harnu reconnects to processes that kept running through a window reload. Their scrollback is
  replayed at once (R-1).
- NG-5 No change to how fast a session starts (R-1).
- NG-6 No setting to turn the wave off. The system's reduced motion setting is honoured, and there the
  wave leaves without the fade (R-2, R-5).

**Anti-goals:** the wave hides output the operator could already read for longer than the fade; it keeps drawing after
it has left; typing during the fade is lost.

## Slices

### S-1 · Show the dot wave while a session boots

- depends-on: —
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/styles/themes.css`, `src/renderer/src/styles/main.css`, `src/renderer/src/lib/boot-wave.ts`, `src/renderer/src/lib/session-host.ts`, `src/renderer/src/components/BootWave.vue`, `src/renderer/src/components/TerminalPane.vue`, `tests/boot-wave.test.ts`, `tests/session-host.test.ts`, `CHANGELOG.md`, `CLAUDE.md`, `docs/user/sessions.md`
- produces: boot-wave
- consumes: existing:session-host, existing:theme-accent
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11, AC-12, AC-13

**1. The design system first.** `design.md` changes before any code:

- §9 and `themes.css`, beside the other motion tokens: `--dur-boot-fade: 700ms` and
  `--ease-soft: cubic-bezier(0.65, 0, 0.35, 1)`.
- §7 table, two rows. "Boot wave" is an ambient loop, drawn on a canvas, only while a session boots. "Boot wave exit"
  takes `--dur-boot-fade` with `--ease-soft`, opacity only.
- §7 "General rule": name the boot wave as the exception to both the 250 ms limit and the rule that a loop animates only
  `transform` and `opacity`. The reason: it runs only while the pane has nothing else to show, and stops drawing when it
  leaves.
- §6, a new section "Boot wave" with the anatomy and numbers below.
- `CLAUDE.md`, the entity table: one row, "Boot wave (terminal pane, §6)" → `BootWave.vue` + `lib/boot-wave.ts`.

**2. The boot record, in `session-host.ts`.** `lib/boot-wave.ts` owns only the type
`SessionBoot { id: number; done: boolean }`, the fade constant and the drawing. `session-host.ts` owns the counter and
every record: it holds a `shallowReactive` map from session id to
`SessionBoot` and exports `sessionBoot(sessionId: string | null): SessionBoot | undefined`. `id` is a counter: each boot
gets a new one. A change sets a new object in the map and never mutates the old one, since the map is shallow.

- `showInHost` calls `createLiveTerminal` with no `await` in between. At the top of that function, before its first
  `await`, and before the xterm is built, it adds `{ id: next, done: false }` when the session is a CLI session:
  `resolveSpawnSpec(entry, sessionId).kind` (`components/spawn-spec.ts`) is `claude-new`, `claude-resume` or
  `claude-fork`, and `isSpawnRefused(entry)` (`lib/cloud-session.ts`) is false. Otherwise it deletes any old record. This is decided once, from the entry at that moment. `resolveSpawnSpec` is pure (it copies the boot override and consumes
  nothing), so the later call that builds the real spawn stays as it is.
- `endBoot(bootId)` sets `done: true`. It finds the record by its boot id, not by session id, so it still works after the session id changes. It does nothing
  when the boot id is undefined, when no record has it, or when that record is already done. It is called on every
  `onPtyData` chunk, so the first one ends the boot; at `onPtyExit`; and from a `finally` in `createLiveTerminal` when
  the function did not reach its `return live` (`ptyCreate` rejects, a late refusal, any thrown error).
  `wireLiveTerminal` takes the boot id as an optional last argument; `adoptLiveTerminal` passes none.
- No output can come before the `onPtyData` subscription: main returns the PTY id with no `await` after it attaches the
  process output (`src/main/pty.ts`, `createPty`), and output events fire only on a later turn of its event loop.
- There is no timeout: a process that prints nothing keeps the wave until it prints or exits. The wave hides nothing in
  that case, because there is no output, and a cap would bring back the blank pane.
- The migrate handler moves the record from the old id to the new one beside the lines that move the live terminal, and
  replaces any record already under the new id. A temporary id becomes real only once the CLI has written its transcript,
  so the terminal exists by then. Every pane learns the new id in the same tick: `stores/sessions.ts` sets `selectedId`
  next to `fireMigrate`, and `lib/pane-tab-sync.ts` renames tabs from its own migrate handler. Vue renders after that
  tick, so no render sees the new id without its record.
- `disposeLiveTerminal` deletes the record, by the terminal's current session id. The close handler deletes it too, before
  its early return, which covers a boot that failed and has no terminal.

**3. The component, `BootWave.vue`.** Prop `boot: SessionBoot`. It is `absolute inset-0 z-10 pointer-events-none`,
`aria-hidden="true"`, with no text and nothing focusable. It has two stacked layers: a backdrop, and over it a canvas with the dots:

```html
<div
  class="pointer-events-none absolute inset-0 z-10"
  aria-hidden="true"
  data-boot-wave
  data-leaving
>
  <div class="boot-wave-backdrop absolute inset-0 bg-bg"></div>
  <div class="boot-wave-dots absolute inset-0">
    <canvas class="anim-overlay-fade h-full w-full"></canvas>
  </div>
</div>
```

```css
.boot-wave-backdrop {
  transition: opacity var(--dur-boot-fade) var(--ease-soft);
}
.boot-wave-dots {
  transition: opacity calc(var(--dur-boot-fade) * 0.7) var(--ease-soft);
}
[data-leaving] > .boot-wave-backdrop,
[data-leaving] > .boot-wave-dots {
  opacity: 0;
}
```

`data-leaving` is there only during the exit. The terminal sits below both, at full opacity the whole time: the opaque backdrop is what hides
the empty xterm during the boot and reveals the CLI as it fades.

- The component owns a local "gone" flag. Mounted with `boot.done` true, it starts gone and renders nothing. That is the
  steady state: the record stays, done, until the terminal is disposed, so coming back to the session later mounts a
  component that renders nothing.
- Mounted with `boot.done` false, the backdrop is opaque from the first frame and the dots are drawn on mount. The canvas
  alone enters with the existing `.anim-overlay-fade` (`--dur`, 140 ms), which softens the dots and delays nothing. Then
  it draws one frame per `requestAnimationFrame`.
- The canvas sits inside a wrapper, and the exit transition is on the wrapper. The two opacities multiply, so a boot that
  ends during the entry leaves smoothly from where it was. On one element the finished entry animation would win over
  the exit.
- When `boot.done` turns true, the root gets `data-leaving`. The dots take 490 ms (0.7 of the token, written in the `design.md` §7 row) and the backdrop all 700, starting together.
  So the dots leave first and the CLI comes up underneath. The CSS above lives in `main.css`.
- The wave keeps moving during the exit. A timer started when `done` turns true sets the gone flag after
  `BOOT_WAVE_FADE_MS` (700, exported by `lib/boot-wave.ts`). Removal and unmount cancel the timer and the animation frame.
- `prefers-reduced-motion: reduce` is read once, on mount, with `window.matchMedia?.(…)`; when `matchMedia` is
  missing (jsdom), motion is allowed. Under it the component draws one still frame (t = 0),
  requests no animation frame, redraws that frame from a `ResizeObserver` on the canvas, and sets the gone flag as soon as `boot.done` is true: no
  `data-leaving`, no timer, no fade. The observer exists only in this mode; the moving wave checks its size on every frame.

**4. The drawing, `drawBootWave(ctx, width, height, dpr, t, color)` in `lib/boot-wave.ts`.** `width` and `height` are
the canvas size in device pixels and `t` is milliseconds since mount. Each frame calls `clearRect`, then for every dot sets `globalAlpha` and calls
`beginPath`, `arc(x, y, r, 0, 2 * Math.PI)` and `fill`. With
`pitch = 24 * dpr`, `nx = ceil(width / pitch)` and `ny = ceil(height / pitch)`, the dot at column `i`, row `j` is:

- centre `x = (i + 0.5) * width / nx`, `y = (j + 0.5) * height / ny`;
- distance `d = hypot(x - width / 2, (y - height / 2) * 1.6) / dpr`;
- wave `w = sin(d / 38 - t / 260) * 0.5 + 0.5`, from 0 to 1;
- radius `(1.1 + 1.6 * w) * dpr`, and `globalAlpha = 0.12 + 0.3 * w`.

These numbers are the approved mockup's, and this section is now their source. The 1.6 makes the ripple an ellipse, wider than tall, to suit a wide pane. `color` is the value of `--color-accent` on
the document root, read once on mount and used as `fillStyle`; a theme change in the middle of a boot does not recolour
that one wave. The canvas
is sized to `Math.round(client size * devicePixelRatio)` on each axis, checked before each frame. A zero-sized canvas draws
nothing. Without a 2D context (jsdom), the component still renders and leaves, and does not draw.

**5. The wiring, `TerminalPane.vue`.** It renders `BootWave` over the terminal and under the drop hint (`z-20`), keyed by `boot.id`, when `sessionBoot(shownId)` exists and the host is not `covered`. `shownId` is the pane's existing
computed: its `sessionId` prop, else the selected session. When a session's id changes, `shownId` and the record change
together and `boot.id` does not, so the key keeps one wave, and it drops the wave at once when the pane switches to another session. Coming back to a session that is
still booting shows the wave again. If two panes ask for the same booting session, both show it.

**6. Docs.** A dated `CHANGELOG.md` entry under `### Added`, and a paragraph in `docs/user/sessions.md`, "The terminal
pane". No i18n key, because there is no text, and no change to `docs/harnu-features.md`, because no agent can act on it.

## Acceptance criteria

`tests/boot-wave.test.ts` is new and `tests/session-host.test.ts` is extended. Both run in jsdom. The existing tests of `session-host.test.ts` keep their real
timers: only the new tests that need a clock turn fake timers on, and they advance them with `advanceTimersByTimeAsync`.
Its `fakeApi` gains `exit(ptyId, evt)` beside `emit`. AC-4 uses an entry with `isShellTerminal: true` and the file's
re-adoption setup. AC-5 and AC-10 change the id through the sessions store, never by calling the handler. AC-10 mounts
`TerminalPane`, types with the fake terminal's `type()` while `[data-leaving]` is present, expects `ptyWrite`, and
checks that focus never leaves the terminal. The new file stubs `matchMedia`, `ResizeObserver`, `requestAnimationFrame`, the canvas 2D context and the canvas client
size (240 by 120), and sets `--color-accent` on the document root. The tests that mount `TerminalPane` live in
`tests/session-host.test.ts`, which already fakes xterm, the metrics, the GPU renderer and the PTY bridge. The context stub
records one dot per `arc` call, with the `fillStyle` and `globalAlpha` at the `fill` that follows it. The `capture` rows use the packaged app in an isolated second instance
(`docs/dev/live-verify-second-instance.md`), with a stub named `claude` first on its `PATH`. The verifying session writes the stub and the capture script in its
scratch directory; neither is committed. The stub answers
`--version` with `2.1.300 (Claude Code)`; otherwise it sleeps 3 s, prints 20 lines of text and waits for input. The theme ids are those of `src/renderer/src/stores/theme.ts`. The frames go to the mission's evidence folder for this step, with a README that says what each one
shows, and are attached to the step's card. The capture clicks the folder's new-session control through the DevTools
Protocol. The click-to-first-byte time is the time from that click to the moment `data-leaving` appears, read by a
`MutationObserver` with `performance.now()`. It runs in the window with the DevTools Protocol's `Page.startScreencast` running, and keeps three frames: `booting` (before the stub prints),
`fading` (the CLI's 20 lines show through while dots are still visible) and `ready` (no dots). At ten frames a second the 700 ms fade gives about seven, so one always qualifies. The verifying session judges the
frames against AC-12's words; the operator's own look is a separate sign-off in the mission.

| id    | statement                                                                                                                                                                                                                                                                                                                                                                                                              | proof                                                                            | refines/inherits | covers             |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------- | ------------------ |
| AC-1  | Asking a host to show a session with no terminal adds a boot record with `done: false` before `ptyCreate` is called.                                                                                                                                                                                                                                                                                                   | test:tests/session-host.test.ts::a boot starts before the process does           | —                | R-1, R-4           |
| AC-2  | The record turns `done` on the first PTY chunk, and is still not done after the fake clock advances 60 s with nothing printed.                                                                                                                                                                                                                                                                                         | test:tests/session-host.test.ts::a boot ends at the first byte                   | —                | R-6                |
| AC-3  | The record turns `done` when the process exits with no output, and when `ptyCreate` rejects.                                                                                                                                                                                                                                                                                                                           | test:tests/session-host.test.ts::a boot that fails or exits also ends            | —                | R-1                |
| AC-4  | No record is added, and output ends no boot, for a session whose terminal is live, a folder terminal, a session refused a spawn, or a re-adopted process.                                                                                                                                                                                                                                                              | test:tests/session-host.test.ts::nothing boots when there is nothing to wait for | —                | R-1                |
| AC-5  | When the temporary id becomes the real one before the first byte, the record keeps its boot id under the new session id, and the first chunk then turns it `done`.                                                                                                                                                                                                                                                     | test:tests/session-host.test.ts::a boot survives the change of session id        | —                | R-5                |
| AC-6  | The wave is in the DOM in the same tick as its mount with its first frame drawn, the backdrop opaque and only the canvas entering. It is `aria-hidden` and `pointer-events-none`, with no text, no image and nothing focusable. The draw gets the computed `--color-accent`.                                                                                                                                           | test:tests/boot-wave.test.ts::shows at once, silent and out of the way           | —                | R-4, R-7, R-8, R-9 |
| AC-7  | With motion allowed, when `done` turns true the wave gets `data-leaving`, is still there 699 ms after that change and gone at 700 ms, with no animation frame left pending. Mounted already done, it renders nothing.                                                                                                                                                                                                  | test:tests/boot-wave.test.ts::fades out, then stops                              | —                | R-5, R-6           |
| AC-8  | At 240 by 120 and dpr 1, `drawBootWave` draws 10 × 5 = 50 dots; at dpr 2 and twice the size, the same 50 at twice the radius for the same t. At dpr 1 every radius is from 1.1 to 2.7 and every alpha from 0.12 to 0.42, bounds included. The radii at t = 0 and t = 400 differ. Every dot has the colour passed in.                                                                                                   | test:tests/boot-wave.test.ts::draws the ripple in one colour                     | —                | R-2, R-3, R-9      |
| AC-9  | With reduced motion the wave draws one still frame, requests no loop, redraws after a resize, and is gone in the tick after `done` turns true, with no `data-leaving`.                                                                                                                                                                                                                                                 | test:tests/boot-wave.test.ts::stays still under reduced motion                   | —                | R-2                |
| AC-10 | `TerminalPane` shows the wave for the booting session it shows, drops it at once when it switches to another session, shows it again on return while still booting, and shows none while covered. Two panes asking for one booting session both show it. A change of session id in the middle of the boot keeps the same DOM element. What the operator types while it leaves reaches the process.                     | test:tests/session-host.test.ts::the wave follows the session the pane shows     | —                | R-1, R-4           |
| AC-11 | `--dur-boot-fade` in `themes.css` and in `design.md` §9 equals `BOOT_WAVE_FADE_MS`, and `main.css` holds the two transition declarations of S-1 step 3 as written there, compared as strings with whitespace collapsed.                                                                                                                                                                                                | test:tests/boot-wave.test.ts::the exit uses the design tokens                    | —                | R-5                |
| AC-12 | In the running app, a slow boot shows the wave in the theme accent, then the CLI's own text showing through the fading dots, then the CLI alone. Three frames each in the `default-dark`, `dracula` and `light` themes, plus one run in `default-dark` with a stub that does not sleep, whose `fading` frame shows its text readable. The time from the click to the first byte in that run is in the evidence README. | capture:/session@booting, fading, ready                                          | AC-6, AC-7, AC-8 | R-1, R-5, R-9      |
| AC-13 | The production build and every gate of the repo's local CI pass (types, lint, format, tests, and the changelog, user-docs, english and spec gates), with the changelog entry and the user guide paragraph in the same PR.                                                                                                                                                                                              | script:scripts/ci/local-pipeline.sh && npm run build                             | —                | —                  |

## Open decisions

| id  | question                                                                         | options                                                | default          | status                                         |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------- | ---------------------------------------------- |
| D-1 | Does the wave carry the CLI's logo or mascot (R-7)?                              | logos; dots only                                       | dots only        | resolved · dots only · 2026-12-18              |
| D-2 | Which colour do the dots take (R-9)?                                             | one colour per provider; the Harnu theme accent        | the theme accent | resolved · the Harnu theme accent · 2026-12-18 |
| D-3 | How long is the fade out, when §7 keeps everything but loops under 250 ms (R-5)? | 360 ms, an existing token; 500 ms; 700 ms, a new token | 700 ms           | resolved · 700 ms, a new token · 2026-12-21    |

## Amendments · Deviations

| date | kind | what changed | by  |
| ---- | ---- | ------------ | --- |
