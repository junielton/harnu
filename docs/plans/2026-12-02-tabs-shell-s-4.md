# Tabs shell S-4 · Open the Fleet by itself — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Fleet panel opens by itself, within 2 seconds, when a session the operator cannot see
starts to need input, fails or gets stuck; it never moves the keyboard focus, and over a browser page in
use no key reaches anything but that page.

**Architecture:** A pure stepper (`lib/fleet-arrival.ts`) turns "which sessions are urgent now" and "which
are quiet now" into "open the panel" with a memory: a boot baseline, a 1 s hold, a flap grace. A thin
wiring in the same file watches the sessions store and drives the ui store's panel flag, recording whether
the panel opened by itself. `view-host.ts` gives the keyboard back to a page when the panel that covered it
closes after a click on its picture, or when nothing else took the keyboard meanwhile.

**Tech Stack:** Vue 3, Pinia, Vitest (jsdom, fake timers), Playwright `_electron` under xvfb, xdotool for
real OS keys and clicks, Electron 39 `WebContentsView`.

**Spec:** `docs/specs/2026-12-02-tabs-shell/spec.md` (Behaviour → The Fleet: "Opens by itself", "Closes",
"Keyboard focus"; slice S-4; AC-14 to AC-17). ADR `docs/adr/0027-tab-layout-per-folder.md`. Mockup screen
`fleet` (the panel is already built by S-3; S-4 draws nothing new).

## The live test (done before any code, 2026-12-03)

**Question:** does a browser page keep the keyboard while a layer covers it?

**How:** the built app in an isolated instance (`xvfb-run`, throwaway `userData`, the `ci` launch fixture), a
local page with an input that records every `keydown`, real OS clicks and keys with `xdotool`. The page is
clicked and typed into, then the Fleet panel is opened over its corner. Script and log:
`.harnu/evidence/mnt-6272efef/stp-7/probe-keyboard-under-frozen-page.*` (gitignored, local).

**Result:**

| Step                             | Focused webContents | Keys reached                                 |
| -------------------------------- | ------------------- | -------------------------------------------- |
| Page clicked, `ab` typed         | the page            | the page got `ab`                            |
| Panel opens, the page freezes    | **none**            | —                                            |
| `cd` typed under the panel       | none                | **nobody**: not the page, not the app        |
| Real click on the frozen picture | the app             | — (the panel stays open: today's code)       |
| `ef` typed after that click      | the app             | **the app** got `ef` (wrong: should be page) |
| Panel closed + `page.focus()`    | the page            | the page got `gh`                            |

Freezing hides the native view (`setVisible(false)`), and a hidden view cannot hold the focus: Chromium
then has no focused webContents and drops every key. **The page cannot keep the keyboard**, so the
Keyboard focus rule's second outcome holds: keys typed while the panel covers the page **are dropped**.
They already never reach anything else. What is missing is the click: today a click on the picture leaves
the panel open and gives the keyboard to the app. `before-mouse-event` on the app's webContents fires for
both a real click and a Playwright (CDP) click, with coordinates in the window's DIP; `focus()` on the
page after the thaw works. This result is recorded as an `amendment` row of the spec.

## Global constraints

- Urgent = needs input, errored, stuck (`FLEET_URGENT_STATES`, D-1). Read from `sessions.fleetEntries`,
  unfiltered: the panel's filter never changes the opening.
- Quiet = visible in a focused window: `sessions.quietIds` (S-2, `lib/visible-sessions.ts`). Never work it
  out again. A full-area view covers the main host, so its session is not quiet.
- `ui.openFleetPanel()` opens the panel (S-3). The panel stays 8px above the footer (`bottom: 32px`).
- Opening by itself never calls `focus()` and never mounts anything that takes the focus.
- The Fleet's own `isViewing` (`fleetStateVerdicts`) still follows the selected session. It only turns a
  needs-you verdict into return-here; the arrival reads `fleetEntries`, which never reads it, so a
  session on screen beside another cannot open the panel through it. Left as is.
- No new IPC: `preload` and `browser-ipc.ts` are out of scope.

## Files

| File                                          | What changes                                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------------- |
| `src/renderer/src/lib/fleet-arrival.ts` (new) | Pure `stepArrival`, constants, `urgentFleetIds`, wiring `startFleetArrival`   |
| `src/renderer/src/stores/ui.ts`               | `openFleetPanel(by)`, `fleetPanelOpenedByArrival`                             |
| `src/renderer/src/stores/sessions.ts`         | Export `quietIds` and `fleetUrgentIds`                                        |
| `src/renderer/src/App.vue`                    | Start the wiring once                                                         |
| `src/renderer/src/components/FleetPanel.vue`  | A click on a frozen browser picture closes the panel                          |
| `src/main/browser/view-host.ts`               | Give the page the keyboard back on thaw                                       |
| `design.md`                                   | Fleet panel "Opening and closing" rewritten; Frozen frame keyboard note       |
| `docs/specs/2026-12-02-tabs-shell/spec.md`    | One `amendment` row (the live test)                                           |
| `docs/user/sessions.md`, `CHANGELOG.md`       | The panel opens by itself                                                     |
| `tests/fleet-arrival.test.ts` (new)           | AC-14, AC-15                                                                  |
| `tests/e2e/ci/fleet-arrival.spec.ts` (new)    | AC-16, AC-17                                                                  |
| `.github/workflows/ci.yml` (outside scope)    | `apt-get install xdotool` in the e2e job: AC-17 needs real OS keys and clicks |

## The arrival rules (`stepArrival`)

Memory per session: `{ known: boolean, pendingSince: number | null, leftAt: number | null }`, plus the
time the boot baseline ends.

- **Baseline.** Until the sessions store has loaded (`foldersLoading` false) and on its first snapshot,
  every urgent session no live input began after the start is recorded as known: it only colours the
  icon (AC-15). Delta 1 replaced the first version's 10 s settle (`BOOT_SETTLE_MS`), which hid a real
  stop in its first seconds: an episode carries `beganAt`, and one restored with its old age stays known
  later too.
- **New urgency.** After the baseline, a session that turns urgent and is not known becomes pending. If it
  is quiet it becomes known at once (the operator sees it). A pending session that stays urgent for
  `ARRIVAL_HOLD_MS` (1 s) and is still not quiet is announced: the panel opens (AC-14, within 2 s).
- **Flap grace.** A known session that stops being urgent keeps its entry for `FLAP_GRACE_MS` (5 min, the
  `mission-cue.ts` value, longer than the 3 min stuck cycle). If it turns urgent again inside the window it
  is known at once, never announced twice (AC-15). A pending one that leaves before its hold is dropped.
- **Closed stays closed.** Nothing is announced again for a session that is still in its episode, so a
  closed panel opens again only when another urgency arrives.
- **Auto-close.** A panel that opened by itself closes when no session is urgent. One the operator opened
  never closes by itself.
- **Wake.** The stepper returns the next time a hold ends; the wiring sets one timer for it, and re-runs on
  every change of the urgent or quiet sets.

## Tasks

### Task 1 · Plan (this file)

- [ ] Commit `docs(plans): plan slice S-4 of the tabs shell (Fleet opens by itself)`.

### Task 2 · AC-14 red, then green

- [ ] Write `tests/fleet-arrival.test.ts` › `opens for a new urgent session`, driving the REAL stores
      (`createPinia`, stubbed `window.api`, seeded folder, fake timers) through `startFleetArrival`:
      a hidden session turns needs-input → panel open within 2 s; same with the needs-input state hidden by
      the filter; same with the main host covered (a full-area view); errored and stuck each open it; a
      quiet session (visible, window focused) does not; with the window unfocused a visible one does.
- [ ] Commit the test alone (`test(fleet-arrival): ... (AC-14, red)`); run it: red (module missing).
- [ ] Implement `lib/fleet-arrival.ts`, the ui store flag, the sessions exports, App.vue wiring.
- [ ] Run green; typecheck; commit `feat(fleet): open the Fleet panel when a hidden session stops`.

### Task 3 · AC-15 red, then green

- [ ] Add `opens once per arrival`: already urgent at startup (also loaded late, inside the settle) →
      closed; a session ended before the restart (transcript needs-input, no live process) → closed and
      not even urgent; flicker (urgent → working → urgent within 5 min) after the operator closed it →
      stays closed; another session turns urgent → opens; auto-close when nothing urgent is left; an
      operator-opened panel never auto-closes; a blip shorter than the hold opens nothing.
- [ ] Commit red (the parts the AC-14 code does not do yet fail), then fix and commit green.

### Task 4 · AC-16 red, then green

- [ ] `tests/e2e/ci/fleet-arrival.spec.ts` › `typing is not interrupted`: built app, own seed (two folders
      `api-gateway` and `web-api`, one session each), wait the boot settle. For each target — a folder
      terminal (`addShellHelper`, text written to a file by the shell), the Markdown editor
      (`addMarkdownHelper` with `initialMode: 'edit'`), a dialog input — type a long string with
      `page.keyboard.type` and a delay, turn the other session needs-input in the middle, assert the panel
      opened by itself during the typing, the focused element did not change, and the whole text arrived.
- [ ] Commit red (the panel never opens on current code), then it goes green with Task 2's code.

### Task 5 · AC-17 red, then green

- [ ] Same spec › `opens over a browser page in use`: open a browser pane on a local page that records
      keys, click it and type with `xdotool`; turn a hidden session needs-input; assert the panel opened and
      the page froze; type with `xdotool`: neither the app nor the page gets keys (the dropped outcome);
      `xdotool` click on the frozen picture: the panel closes, the page thaws, `xdotool` keys reach the page.
- [ ] Commit red (the click leaves the panel open and the keys go to the app).
- [ ] `FleetPanel.vue`: a capture `pointerdown` on `[data-testid="browser-frozen"]` closes the panel.
- [ ] `view-host.ts`: at freeze, remember whether the page held the focus; an app `mouseDown` (left button,
      `before-mouse-event`) inside a frozen view's reported rect and under no overlay asks for the page's
      focus at its thaw (valid 1 s); on thaw, focus the page when asked, or when it held the focus at freeze
      and no webContents has the focus now (nothing took the keyboard meanwhile).
- [ ] CI: install `xdotool` in the e2e job. Commit green.

### Task 6 · Docs and contracts

- [ ] `design.md` Fleet panel "Opening and closing": replace "nothing opens it by itself" with the arrival
      rule and say why (the operator decided on 2026-12-02 that a session that stopped matters more than
      anything on screen; R-11). Frozen frame: keys are dropped while frozen; a click on the picture gives
      the page the keyboard back.
- [ ] Spec Amendments: one `amendment` row with the live test result.
- [ ] `docs/user/sessions.md` "The Fleet"; `CHANGELOG.md` `## 2026-12-03` Added.
- [ ] No `docs/harnu-features.md` change: no verb, ACK or agent affordance changes.

### Task 7 · Verify and ship

- [ ] `npm run typecheck`, `npm run lint`, `npm run build`,
      `nice -n 19 scripts/ci/local-pipeline.sh --fast --base origin/feat/tabs-shell-s2-session-host`, the new
      e2e spec under `xvfb-run`.
- [ ] Captures (`fleet@busy` opened by itself over a takeover and over a browser page, both themes, 1280 and 1600) with an alignment measure, in `.harnu/evidence/mnt-6272efef/stp-7/` with a README.
- [ ] Push, clean tree, `.harnu/REPORT.md`, report to the leader.

## Risks

- **Boot data trickles in.** Liveness and registry states arrive after the first model load. A restored
  request or registry entry keeps its old date and is baselined; a state with no date (a stuck verdict
  reached after the load) is announced. A slower machine could leak a false opening after boot. The
  operator's rule (a false alarm beats a miss) accepts that.
- **Window focus while a page has the keyboard.** `quietIds` reads `windowFocused` from `window` focus and
  blur; if the renderer gets `blur` while a page in the same window has the focus, a visible session would
  count as not quiet and could open the panel. Observed in the e2e, reported if true (S-2's rule).
- **DIP vs CSS.** `before-mouse-event` gives DIP; the reported rect and overlays are CSS. The hit test
  divides by the app zoom factor; verified only at zoom 1.
- **A short window after the click.** Between the click on the picture and the thaw (one frame + IPC) the
  app holds the keyboard; a key typed in those few ms reaches the app.
- **xdotool in CI.** The e2e job installs it; without it the AC-17 test fails loudly (never skips).
