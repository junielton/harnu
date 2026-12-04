# Tabs shell S-2 · Show several sessions with one host — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One shared set of live session terminals that any number of `TerminalPane` hosts can show at once, a Claude
pane opened to the side that is one of those hosts (with its session key), and a set of visible sessions that parking,
seen, notifications, voice and Return here read instead of `selectedId`.

**Architecture:** The module-level state and handlers of `TerminalPane.vue` (live terminal cache, create dedup, boot
queue, wake queue, re-adoption, injection gate and watchdog, close / reload / park / migrate handlers, theme and font
broadcast) move to `src/renderer/src/lib/session-host.ts`. `TerminalPane.vue` becomes a thin host: it registers its
element under a host id and asks the module to show one session. A small reactive registry in
`src/renderer/src/lib/visible-sessions.ts` records what each host shows and whether it is covered; pure functions derive
the sessions on screen (never parked) and the visible ones (seen and quiet while the window has the focus). Main keeps a
set of on-screen session keys instead of one `selectedSessionKey`.

**Tech Stack:** Vue 3 + Pinia, xterm.js, Electron IPC, vitest (jsdom for host tests).

**Spec:** `docs/specs/2026-12-02-tabs-shell/spec.md` (slice S-2, AC-5 to AC-8), `docs/adr/0027-tab-layout-per-folder.md`
(decisions 4 and 5).

## Global Constraints

- English only in code, comments, commits, tests, docs. Neutral names only (Acme, example-web, `/work/acme`).
- Conventional Commits, no attribution lines. Every commit passes `npm run typecheck`.
- Files may touch: `src/renderer/src/components/TerminalPane.vue`, `HelperPane.vue`, `HelperStack.vue`,
  `src/renderer/src/lib/**`, `src/renderer/src/stores/**`, `src/renderer/src/composables/**`, `src/renderer/src/App.vue`,
  `src/main/pty.ts`, `src/main/fleet-policy.ts`, `src/preload/index.ts`, `tests/**`, `docs/user/sessions.md`,
  `CHANGELOG.md`. Anything else only when a gate or a type check forces it, and it is listed in the report.
- No new i18n key (the locale files are out of scope): the slice adds no visible text.
- Tests: `nice -n 19 npx vitest run --minWorkers=1 --maxWorkers=4 <files>`. At most 8 cores in total.
- A committed red test is never rewritten once green; later changes only add to it.
- "Visible session" (spec, Behaviour): its tab is the active tab of its group and nothing covers it. "Focused session"
  keeps meaning `selectedId` (ADR 0027 §5): footer, send-to-session and session shortcuts do not change.

## Decisions (what a new session could not guess)

**Order of work (packet rule).** Task 1 moves code without changing behaviour and lands alone with the existing suite
green. Only then do hosts multiply.

**`lib/session-host.ts` API** (module singleton; no Vue component state):

```ts
export interface HostOptions {
  focusRegionId: string
  primary?: boolean
}
export function installSessionHost(): void // idempotent: store handlers, queues, theme/font watches
export function registerHost(hostId: string, el: HTMLElement, opts: HostOptions): void
export function unregisterHost(hostId: string): void // detaches what it shows; never disposes
export function showInHost(hostId: string, sessionId: string | null): Promise<void>
export function setHostCovered(hostId: string, covered: boolean): void
export function sessionInHost(hostId: string): string | null
export function focusHost(hostId: string): void
export function livePtyIdFor(sessionKey: string): string | null // moved from TerminalPane
export function shouldMarkExited(reason?: 'natural' | 'park'): boolean // moved from TerminalPane
```

- A host _wants_ one session (`showInHost`). A session is attached in at most one host: the host that asked last wins;
  the host it left is empty, and when the winner lets the session go, the next host that still wants it takes it back.
- A new terminal is opened into the host that asked for it. A background boot (agent queue, wake queue) and
  re-adoption open into the primary host (the main pane), else any registered host, else wait for one; they land
  detached unless a host wants that session.
- Each attached terminal has its own `ResizeObserver` on its own host; font changes refit every attached terminal in
  its own host; WebGL is held only while attached (BUG-267 rule kept).
- `TerminalPane.vue` props: `hostId` (default `MAIN_PANE_ID`), `sessionId` (default: follow `sessions.selectedId`),
  `covered` (default false), `registerFocus` (default true; a side host lets `HelperPane` own its focus region).
- `TerminalPane.vue` stays always mounted in `App.vue` (BUG-103 guard is unchanged), and `installSessionHost()` is
  called from its setup, so the queues never depend on which view is in front.

**Side Claude pane.** `HelperPane.vue` renders `<TerminalPane :host-id="pane.id" :session-id="key" :covered="…"
:register-focus="false">` for `claude` (key `pane.sessionId`) and `claude-fork-pending` (key `pane.pendingSynthId`, the
fork synthetic the shared host spawns as `claude-fork`, so the migrate handler keeps the same process when the pane
resolves to `claude`). Pane types and `helpers.json` do not change. Closing the pane detaches the session (it keeps
running, as a closed session tab does); `useSessionActions.openToSide` keeps its guards.

**`lib/visible-sessions.ts`** (reactive state + pure functions):

```ts
export interface HostView {
  hostId: string
  sessionId: string | null
  covered: boolean
}
export const hostViews: Map<string, HostView> // reactive, written by session-host only
export function sessionsOnScreen(views: Iterable<HostView>, claimed?: Iterable<string>): Set<string>
export function visibleSessions(views: Iterable<HostView>): Set<string>
export function quietSessions(views: Iterable<HostView>, windowFocused: boolean): Set<string>
```

- On screen = every session a host shows, covered or not, plus `claimed` (the sessions of the Claude panes of the
  folder on screen, whose stack unmounts under a full-area view). Never parked.
- Visible = shown and not covered. Quiet = visible while the window has the focus, else empty.
- Main host `covered` = `!showTerminalForeground || sessionCollapsed` (App.vue). Side host `covered` = another pane of
  the stack is maximized or expanded.

**Main.** `pty.ts` replaces `selectedSessionKey` with `onScreenSessionKeys: Set<string>`, set by a new
`pty:setOnScreen` (`window.api.ptySetOnScreen(keys: string[])`) that the renderer sends synchronously whenever the set
changes (before a create, so a spawn's own cap check can never park a session on screen). `pty:touchFocus` keeps
stamping `lastFocusedAt` only. `pty:rekey` moves membership. `LiveSession.isSelected` keeps its name in
`fleet-policy.ts`, documented as "on screen". The pure membership lives in an exported `OnScreenSessions` class in
`pty.ts` so a test needs no Electron.

**Consumers that move to the quiet set:** seen (`stampViewed` for each session entering it), Return here
(`closure-core.ts` ctx `viewing: ReadonlySet<string>` replaces `selectedId`), notifications (`decideNotification` ctx
`isVisible`: focused and visible returns `null`, per AC-8 "sends no notification"), voice (`speakNotification` focus and
the router's `speechContext().isViewing(id)`). The triage strip and the fleet `isViewing` verdict read the visible set
(no focus gate, like the selection they replace). Everything else keeps `selectedId`.

## Review Focus

1. A session wanted by two hosts at once (selected in the main pane and open to the side): one process, shown in the
   last host that asked, given back when that host lets go. Test in Task 2.
2. A host unmounted while its terminal is being created (rapid switch): the new terminal lands detached, not stacked in
   a dead host. Test in Task 2.
3. Window reload with a side session running: re-adopted with scrollback, not resumed a second time. Test in Task 3.
4. A synthetic that migrates while shown in a side host: same process, same host. Test in Task 3.
5. Parking a session shown in a side host: its host empties, the next show resumes it once. Test in Task 3.

---

### Task 1: Move the queues and handlers out of TerminalPane (no behaviour change)

**Files:** Create `src/renderer/src/lib/session-host.ts`; modify `TerminalPane.vue`.

- [ ] Move every module-level cache and function of `TerminalPane.vue` into `session-host.ts`, with the single host
      kept as today (`attachedId`). Store and IPC subscriptions move into `installSessionHost()` (idempotent, lazy: nothing
      touches `window.api` at import). `TerminalPane.vue` keeps its template, drop handling and the selection watch.
- [ ] Run `nice -n 19 npx vitest run --minWorkers=1 --maxWorkers=4` on the whole suite, and `npm run typecheck`. All
      green as before.
- [ ] Commit `refactor(terminal): move the session queues and handlers out of TerminalPane`.

### Task 2: Two hosts share the live terminals (AC-5)

**Files:** `tests/session-host.test.ts` (jsdom; `vi.mock` of `@xterm/xterm`, the addons, `terminalMetrics`,
`terminal-gpu-renderer`, `terminal-file-links`), `session-host.ts`, `TerminalPane.vue`.

- [ ] Test `two hosts share the live terminals`: hosts A and B registered; A shows s1, B shows s2 → two `ptyCreate`,
      both terminals attached in their own host; data for each pty reaches only its terminal; typing in each writes to its
      own pty; each terminal has its own resize observer (resize of B's host refits only s2). Then B shows s1 → no new
      `ptyCreate`, s1's element is in B, A is empty, data sent during the move is written, `refresh` is called (repaint).
      Then B shows s2 again → s1 returns to A. Plus the Review Focus 1 and 2 cases.
- [ ] Run it: FAIL (one `attachedId`: showing in B detaches A).
- [ ] Implement the host registry per the Decisions, then the props of `TerminalPane.vue`.
- [ ] Run the test and the suite; commit `test(session-host): …` before, `feat(session-host): …` after.

### Task 3: The side Claude pane is a host with its session key (AC-6)

**Files:** add to `tests/session-host.test.ts`; `HelperPane.vue`, `HelperStack.vue` (only if a prop must pass).

- [ ] Test `side session has its session key`: mount `HelperPane` with a `claude` pane (session s1) → `ptyCreate` gets
      `sessionKey: 's1'`, kind `claude-resume`; `livePtyIdFor('s1')` returns its pty (what `deliverUserTurn` and the
      messaging path use); main pane selecting s1 creates nothing new; `onPtyHibernated({sessionKey:'s1'})` empties the
      side host and the next show resumes once; a reload (`ptyListLive` lists s1) re-adopts with `ptyReplay` and no
      `ptyCreate`; a migrate `synthetic-x → s2` keeps the process.
- [ ] Run it: FAIL (`ptyCreate` has no `sessionKey`).
- [ ] Implement per the Decisions; commit test, then feat.

### Task 4: Sessions on screen are never parked (AC-7)

**Files:** `tests/visible-sessions.test.ts`, `lib/visible-sessions.ts`, `session-host.ts`, `src/main/pty.ts`,
`src/main/fleet-policy.ts` (doc), `src/preload/index.ts`.

- [ ] Test `sessions on screen are never parked`: `sessionsOnScreen` holds a covered host's session and a claimed one,
      not a session no host shows; `OnScreenSessions` set/has/rekey; `evaluateFleet` over a cold fleet above the cap built
      with `isSelected: onScreen.has(key)` never names an on-screen key and names the cold one that is not; showing two
      sessions in two hosts sends `ptySetOnScreen` with both before their `ptyCreate`.
- [ ] Run: FAIL (missing exports). Implement; commit test, then feat.

### Task 5: Visible sessions are seen and quiet (AC-8)

**Files:** `tests/visible-sessions.test.ts`, `closure-core.ts`, `session-notify.ts`, `sessions.ts`,
`command-router.ts`, `command-dispatch.ts`, and the tests that pin the old `isSelected` names.

- [ ] Test `visible sessions are seen and quiet`: with two visible sessions and the window focused, a needs-input edge
      on either calls neither `notify` nor a toast, both get a fresh `lastViewedAt`, neither is in `forgottenSessions`,
      `speech.say` for either is dropped as `focused`; a hidden session, a covered one, and any session with the window
      blurred still notify, still speak and can be in Return here.
- [ ] Run: FAIL. Implement per the Decisions; update the old `isSelected` tests to the new names and the AC-8 rule;
      commit test, then feat.

### Task 6: Docs and gates

- [ ] `CHANGELOG.md` (Changed: two sessions side by side share one terminal; a visible session stays quiet),
      `docs/user/sessions.md` (open to the side, parking, quiet rule).
- [ ] `npm run typecheck`, `npm run lint`, `npm run build`,
      `nice -n 19 scripts/ci/local-pipeline.sh --fast --base origin/feat/tabs-shell-s3-fleet-panel`.
- [ ] Live check: second isolated instance, two sessions side by side, typing and output in both, then a window reload.
- [ ] Push, `.harnu/REPORT.md`, report to the leader.
