# Tabs shell S-3 · Fleet footer icon and panel — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Fleet icon in the footer, coloured by the most urgent session, that opens a floating panel
listing every non-idle session across folders, with the old rail's order button and state filter.

**Architecture:** A pure module (`lib/fleet-list.ts`) classifies, orders, counts and folds the list. The
sessions store builds one cached entry per session from the verdicts it already keeps; the layout store
persists the order and the filter under the old rail's two keys; the ui store holds the panel's open flag.
`FleetPanel.vue` renders the panel; `StatusFooter.vue` swaps its supervision count for the icon and mounts
the panel. Nothing opens by itself (that is S-4).

**Tech Stack:** Vue 3 SFC, Pinia, Tailwind v4 tokens, vue-i18n 11, Vitest (jsdom), lucide-vue-next.

**Spec:** `docs/specs/2026-12-02-tabs-shell/spec.md` (Behaviour → The Fleet; slice S-3; AC-9 to AC-13).
Mockup: `docs/design/tabs-shell/` screen `fleet` (`parts/fleet.js`, `parts/shell.js` `mk-ft`,
`mockup.css` lines 1199–1304).

## Global Constraints

- States, in this fixed order: needs input, errored, stuck, working, done. Idle sessions are left out.
- Urgent = needs input, errored, stuck (D-1). Stuck = no sign of life for 3 minutes (`STUCK_AFTER_MS`).
- Inside a state: by creation, newest first; the order button turns it around inside each state only.
- Icon: no number; amber (`text-warning`) for needs input, red (`text-red`) for errored and stuck, green
  (`text-green`) for working, neutral (`text-text-3`) for done and for none. Tooltip says counts in words.
- Filter changes the list only, never the icon or the counts; a hidden urgent session shows
  "{n} hidden by the filter" with Show all.
- The sidebar's text filter does not change the Fleet.
- Allow and Deny only while Harnu holds the request (`sessions.pendingApprovalList` has one for it).
- Click on card or row: `sessions.activateSession(id)`, then close the panel.
- Closes with its `x`, its icon, or Esc while it has the focus; not with a click elsewhere. Other footer
  popovers draw above it (`z-50` vs the panel's `z-40`) and do not close it.
- The panel never gets shorter while open.
- Storage keys kept: `om2tab.inboxRailOrder` (`'newest-first' | 'oldest-first'`) and
  `om2tab.inboxRailHiddenStates` (array of state ids).
- New names only: `tests/sidebar-dock.test.ts` asserts `InboxRail.vue`, `FleetBoardCard.vue`,
  `data-dsqa^="fleet-rail"`, the text "Fleet rail", and the ids `view.fleetRail`, `inbox.toggleOrder`,
  `inbox.filter`, `inbox.showAll` stay gone. No new keybinding in this slice.
- Every visible string through `$t`, in `en.json` and `pt-BR.json`. Every icon button has `title` +
  `aria-label`. No raw colours; tokens only.
- "Keep it" / "Hide it" on a question card are not built (NG-4).

## Review Focus

1. A session dead since before a restart whose transcript tail says needs-input must not read urgent:
   pass `isLive` and `registryState` into `isNeedsInput` (fleet-list test "a dead session is not urgent").
2. An archived session never appears (store test in `tests/fleet-panel.test.ts`).
3. A stored order or filter value that is unknown (`'sideways'`, `'idle'`) falls back to the default /
   is dropped, never hides everything (fleet-list test "stored choices are validated").
4. Every state hidden by the filter: the list says so with Show all instead of an empty panel
   (panel test "filter hides states from the list only").
5. A session with no parseable `created` sorts after every valid one in both directions
   (fleet-list test "order turns inside each state").

---

### Task 1: The pure list (`lib/fleet-list.ts`) and the stored choices — AC-11

**Files:**

- Create: `src/renderer/src/lib/fleet-list.ts`
- Modify: `src/renderer/src/stores/layout.ts` (add `fleetOrder`, `fleetHiddenStates`, actions)
- Test: `tests/fleet-list.test.ts`

**Interfaces — Produces:**

- `type FleetListState = 'needs-input' | 'errored' | 'stuck' | 'working' | 'done'`
- `const FLEET_LIST_STATES: readonly FleetListState[]` (the order above)
- `const FLEET_URGENT_STATES: ReadonlySet<FleetListState>`
- `type FleetOrder = 'newest-first' | 'oldest-first'`; `DEFAULT_FLEET_ORDER = 'newest-first'`
- `interface FleetEntry { sessionId: string; state: FleetListState; created: number | null }`
- `classifyFleetListState(sig: { taskState?; transcriptState?; registryState?; hasParkedApproval?;
isLive?; activity: FleetActivity }): FleetListState | null` — needs-input via `isNeedsInput`, `failed` →
  errored, `completed` → done, else `activity` (`idle` → `null`).
- `orderFleetList(entries: readonly FleetEntry[], order: FleetOrder): FleetEntry[]` — grouped in
  `FLEET_LIST_STATES` order; inside a state by `created` in `order`; `null` after valid ones in both
  directions; ties by `sessionId` ascending. Never mutates.
- `fleetCounts(entries): Record<FleetListState, number>`
- `fleetIconState(entries): FleetListState | null` — first state in order with a session.
- `fleetPanelView(ordered: readonly FleetEntry[], opts: { hidden: ReadonlySet<FleetListState>;
showAll: boolean; foldAfter?: number }): { cards: FleetEntry[]; rows: FleetEntry[];
folded: Partial<Record<FleetListState, number>>; foldable: boolean; hiddenUrgent: number }` —
  `cards` = visible urgent, `rows` = visible others (first `foldAfter`=4 unless `showAll`),
  `folded` = per-state count of the rest, `hiddenUrgent` = urgent entries in hidden states.
- `isFleetListState(v: string): v is FleetListState`, `isFleetOrder(v: unknown): v is FleetOrder`
- Layout store: `fleetOrder: Ref<FleetOrder>` (`persistedRef`, key `om2tab.inboxRailOrder`,
  `validate: isFleetOrder`), `fleetHiddenStates: Set<FleetListState>` (`persistedSet`, key
  `om2tab.inboxRailHiddenStates`, `validate: isFleetListState`), `toggleFleetOrder()`,
  `toggleFleetState(state)`, `showAllFleetStates()`.

- [ ] **Step 1: Write the failing tests** in `tests/fleet-list.test.ts` (jsdom env):
  - `order turns inside each state` — entries across needs-input/working/done with distinct `created`
    and one `created: null`; newest-first gives states in fixed order, newest first inside each, null
    last; oldest-first reverses inside each state, states stay in order, null still last. Then
    `localStorage['om2tab.inboxRailOrder'] = 'oldest-first'` before `createPinia()` →
    `useLayoutStore().fleetOrder === 'oldest-first'`; `toggleFleetOrder()` writes `'newest-first'` back
    to the same key. Same for `om2tab.inboxRailHiddenStates = '["working"]'` → `fleetHiddenStates` has
    `working`.
  - `a dead session is not urgent` — `transcriptState: 'needs-input', isLive: false, activity: 'idle'` →
    `null`; `hasParkedApproval: true` → `'needs-input'`; `taskState: 'failed'` → `'errored'`;
    `taskState: 'completed'` → `'done'`; `activity: 'stuck'` → `'stuck'`.
  - `icon follows the first state and ignores the filter` — `fleetIconState` for urgent mixes; `[]` → null.
  - `folds after four` — 1 needs + 6 working + 1 done → 1 card, 4 rows, `folded {working: 2, done: 1}`;
    `showAll` → 7 rows; hiding `needs-input` → 0 cards, `hiddenUrgent: 1`.
  - `stored choices are validated` — `'sideways'` order → default; `["idle","working"]` → only `working`.
- [ ] **Step 2: Run** `nice -n 19 npx vitest run --maxWorkers=4 tests/fleet-list.test.ts` → FAIL (module
      missing). Commit the red test: `test(fleet): fleet list order, classification and stored choices (red)`.
- [ ] **Step 3: Implement** `fleet-list.ts` and the layout-store additions.
- [ ] **Step 4: Run** the same command → PASS; `npm run typecheck` passes.
- [ ] **Step 5: Commit** `feat(fleet): pure fleet list and the old rail's stored order and filter`.

### Task 2: The store list and the panel — AC-10, AC-12, AC-13

**Files:**

- Modify: `src/renderer/src/stores/sessions.ts` (cached `fleetEntryOf`, `fleetEntries`, `fleetStateSince`)
- Modify: `src/renderer/src/stores/ui.ts` (`fleetPanelOpen`, `openFleetPanel`, `closeFleetPanel`,
  `toggleFleetPanel`)
- Create: `src/renderer/src/components/FleetPanel.vue`
- Modify: `src/renderer/src/i18n/en.json`, `pt-BR.json` (namespace `fleet`)
- Test: `tests/fleet-panel.test.ts`

**Interfaces:**

- Consumes: Task 1 exports; `sessions.pendingApprovalList`, `resolveApproval(requestId, 'allow'|'deny')`,
  `activateSession(id)`, `folderHeaderLabelOf(id)`, `findSessionById(id)`, `failureBadge`.
- Produces: `sessions.fleetEntries: FleetEntry[]` (unordered, every folder, no sidechain, no folder
  terminal, no archived, ignores the sidebar text filter); `sessions.fleetStateSince(id): number`
  (epoch ms the session entered its current Fleet state: stamped on change, first seen = `modified`,
  a held approval's `createdAtMs` wins for needs-input). `FleetPanel.vue` has no props; it reads
  `ui.fleetPanelOpen` from its parent's `v-if`.

Panel anatomy (mockup `.fp*`): fixed `bottom: 32px; right: 8px; width: 300px; z-40`, `max-height: 640px`,
`bg-sidebar`, `border-border-2`, `rounded-lg`, `shadow-pop`. Header 30px: `Layers` 12px, "Fleet", order
button (`ArrowDownWideNarrow` / `ArrowUpNarrowWide`), filter button (`ListFilter`, accent + 6px dot when
active), close (`X`); buttons 22×22. Notice `.fp-miss`. Body padding 8, gap 6. Card: ring + title + age,
mono caption line, folder in `text-text-4`; `border-warning-line` (needs) / `border-red-line` (errored,
stuck); Allow (accent) and Deny (bordered) at `padding: 2px 10px 9px 34px`. Row 26px. Fold button
"{n} more working · {n} done" / "Show less". Filter popover 220px at `top: 34px; right: 28px`: head
"Filter states" + Show all; one row per state with dot, label, unfiltered count, `ToggleSwitch`.
The panel keeps a `min-height` equal to the tallest height it reached while open.

- [ ] **Step 1: Write the failing tests** in `tests/fleet-panel.test.ts` (real Pinia, stubbed
      `window.api` as `tests/sidebar-dock.test.ts` does, sessions pushed into `folders`):
  - `actions follow the held request` — a needs-input session with a held approval shows a card with
    Allow and Deny; Allow calls `resolveApproval('r1','allow')`; after `removePendingApproval('r1')`
    (and `taskState` still needs-input) the card stays and has no Allow/Deny; clicking the card calls
    `activateSession('s1')` and `ui.fleetPanelOpen` turns false; clicking a working row does the same.
  - `urgent are cards, the rest fold after four` — 6 working + 1 done + 1 errored → one card, four rows,
    fold button text "2 more working · 1 done"; click → 7 rows and "Show less".
  - `filter hides states from the list only` — hiding `needs-input` with one needs session: no card,
    notice "1 hidden by the filter"; Show all clears the filter; the filter rows show unfiltered counts;
    hiding every state shows the notice-free "every state is hidden" line with Show all.
  - `archived and idle sessions are left out; text filter ignored` — on `sessions.fleetEntries`.
- [ ] **Step 2: Run** `nice -n 19 npx vitest run --maxWorkers=4 tests/fleet-panel.test.ts` → FAIL.
      Commit red: `test(fleet): fleet panel cards, rows, filter and held-request actions (red)`.
- [ ] **Step 3: Implement** store additions, ui flag, i18n keys, `FleetPanel.vue`.
- [ ] **Step 4: Run** → PASS; typecheck passes.
- [ ] **Step 5: Commit** `feat(fleet): the floating Fleet panel`.

### Task 3: The footer icon — AC-9

**Files:**

- Modify: `src/renderer/src/components/StatusFooter.vue` (drop the supervision dot + count; add the
  icon first in the right cluster; mount `<FleetPanel v-if="ui.fleetPanelOpen" />`)
- Modify: `tests/status-footer-*.test.ts` fakes (add `fleetEntries: []` and friends)
- Test: `tests/status-footer-fleet.test.ts`

- [ ] **Step 1: Write the failing test** `icon colour and words`: with the real stores, no sessions → icon
      `text-text-3`, title "Fleet: nothing running"; working only → `text-green`; + stuck → `text-red`;
  - needs → `text-warning`; title "Fleet: 1 needs you, 1 stuck, 2 working"; no digit rendered inside
    the button; hiding `needs-input` in the filter leaves `text-warning`; click toggles the panel and
    `aria-expanded`; the supervision count is gone.
- [ ] **Step 2: Run** → FAIL. Commit red.
- [ ] **Step 3: Implement.** `fleetWords(counts, t)` lives in `fleet-list.ts` only if it is pure over a
      `t`; otherwise in the component.
- [ ] **Step 4: Run** the new test and every `tests/status-footer*.test.ts`, `tests/sidebar-*.test.ts` →
      PASS.
- [ ] **Step 5: Commit** `feat(fleet): the Fleet icon replaces the footer's session count`.

### Task 4: Contracts, live look, gates

- [ ] `design.md`: new "Fleet icon and panel" section under the Footer, replacing "Supervision-load
      counter"; the Inbox rail section points at it.
- [ ] `CHANGELOG.md` (`## 2026-12-02`, Added), `docs/user/sessions.md`, `docs/user/approval-inbox.md`.
- [ ] Live captures in an isolated second instance (`docs/dev/live-verify-second-instance.md`), states
      staged over CDP through the Pinia store with neutral folders: `fleet@default`, `fleet@busy`,
      `fleet@hidden`, plus filter open; dark and light; 1280 and 1600. Alignment measured (row item centres
      within 0.75px, equal baselines, nothing moves on hover). Save to
      `.harnu/evidence/mnt-6272efef/stp-5/` with a README.
- [ ] `npm run typecheck`, `npm run lint`, `npm run build`,
      `nice -n 19 scripts/ci/local-pipeline.sh --fast --base origin/feat/tabs-shell`.
- [ ] Push, clean tree, `.harnu/REPORT.md`, report to the leader.

## Risks

- `StatusFooter` tests mock the sessions store; the new icon reads new getters — update every fake.
- `classifyFleetState` and `isNeedsInput` callers without `isLive` may show ghost needs-input after a
  restart (facts file): the entry passes `isLive`.
- Age is "time in this state"; before the first observed change it falls back to `modified`.
- A browser page under the panel: `useNativeOverlay('fleet-panel', el)` freezes it; the click-to-close
  on the frozen picture is S-4.
