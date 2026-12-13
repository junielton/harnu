---
status: approved
date: 2026-12-11
tier: large
---

# Usage Dashboard: show token usage

Mockup: `docs/design/usage-dashboard-tokens/mockup.html` (open it in a browser pane; the parts tagged NEW are
what this spec adds, with sample data).

## Problem

The Usage Dashboard (takeover, `UsageDashboard.vue`) shows cost, requests, sessions and rate-limit %, but tokens
only appear per session: the Explorer table's Tokens column and the Session anatomy inspector. Nothing answers
"how many tokens did I use this week, and of what kind?".

The data is already computed. `CostBucket` (`src/main/usage-cost-core.ts`) carries a `TokenBreakdown` per
day × model × session, and `buildDailyCostRollup` and `buildModelCostRollup` add those tokens up. The dashboard
snapshot drops them on the way out: `UsageBiDay` (`src/main/usage-bi.ts`) has `costUsd` and `costByModel`, no
tokens, and `buildDailyModelBreakdown` (`src/main/usage-bi-core.ts`) folds cost only. The models block
(`ModelCostRollup`) already ships `tokens`, but the Top models list shows only cost and requests.

Cache reads dominate the raw count. In the mockup's sample, which uses typical proportions, they are about 385M
tokens against about 38M of input, output and cache writes over 14 days, so a single total hides the input and
output signal.

Request atoms:

- R-1 Show token usage in the Usage Dashboard, not only requests and dollar amounts.
- R-2 Leave cache reads out of the headline token numbers, with a way to see them (the checkbox in the mockup).
- R-3 Split the token chart by token type by default.
- R-4 Add the colors the token types need to the design system.

## Goals

- G-1 The KPI strip has a "Tokens today" tile: input + output + cache writes, with today's cache reads on the
  foot line.
- G-2 The main chart has a Tokens metric. Its bars stack by token type (input, output, cache write) by default,
  can be split by model instead, and have an "Include cache reads" checkbox, off by default. The footer gives
  the range total and says whether cache reads are included; with them excluded, the hover box still shows the
  day's cache reads.
- G-3 The Activity calendar has a Tokens metric, and a day's summary line includes its token count.
- G-4 Top models shows each model's tokens and cached tokens on its secondary line, with a thin bar of its token
  mix.

**Non-goals:**

- NG-1 No per-hour token data. The 24h range keeps showing the most recent day, as it does for cost (R-1).
- NG-2 No token figure on Top projects or Top sessions; the Explorer table already sorts sessions by tokens (R-1).
- NG-3 No change to how tokens are counted or priced in `usage-cost-core.ts` (R-1).

**Anti-goals:** the headline token number including cache reads by default; a token metric that ignores the
model filter chips (tokens are per-model data, unlike Rate-limit %); a raw color in a component instead of a
`themes.css` token.

## Slices

### S-1 · Daily tokens in the dashboard snapshot

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/usage-bi.ts`, `src/main/usage-bi-core.ts`, `src/preload/index.ts`, `tests/usage-bi-core.test.ts`
- produces: day-tokens
- consumes: existing:cost-buckets
- acs: AC-1, AC-2

`UsageBiDay` gains `tokens: TokenBreakdown` (from `buildDailyCostRollup`, which already sums them) and
`tokensByModel: Record<string, TokenBreakdown>` (from `buildDailyModelBreakdown`, extended to fold tokens beside
cost). A day with no priced requests has an empty breakdown and an empty map.

The per-day assembly moves out of `usage-bi.ts`: today `buildDaysBlock` is private there, and that file imports
`electron`, so no test can reach it. It becomes an exported, electron-free function in `usage-bi-core.ts` (with
`UsageBiDay` beside it), `usage-bi.ts` calls it, and AC-1 and AC-2 test it directly.

### S-2 · Token colors, KPI tile and the Tokens chart metric

- depends-on: S-1
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/styles/themes.css`, `tests/usage-dashboard-theme-tokens.test.ts`, `src/renderer/src/components/UsageDashboardKpiStrip.vue`, `src/renderer/src/components/UsageDashboardStackChart.vue`, `src/renderer/src/components/UsageDashboard.vue`, `src/renderer/src/components/usage-dashboard-format.ts`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `tests/usage-dashboard-format.test.ts`, `CHANGELOG.md`, `docs/user/usage.md`
- produces: token-colors, tokens-chart
- consumes: day-tokens
- acs: AC-3, AC-4, AC-5, AC-6, AC-7, AC-8

Four new color tokens, `--color-tok-input`, `--color-tok-output`, `--color-tok-cache-write` and
`--color-tok-cache-read`, are written into `design.md` §9 and the "Usage Dashboard (takeover)" section of §6 first,
then defined in every theme block of `themes.css` (the file requires the full set in each). They live in `:root`
outside `@theme`, like `--color-syntax-*`: no utility class uses them and the chart reads them through `var()`, so
Tailwind would drop them from `@theme`. The header's full-token-set count gains the four. The same design.md change
updates the KPI strip paragraph of §6: six cards in `repeat(6, 1fr)` with **Tokens today** after **Cost today**,
dropping to 3 columns when the strip itself is under 900px and 2 under 480px (a container query). `ChartMetric` becomes
`'cost' | 'tokens' | 'rate' | 'sessions'`. The split (type or model) and the cache-read checkbox are view state of
the chart, not persisted.

### S-3 · Tokens in the calendar and Top models

- depends-on: S-2
- substrate: worktree
- files-may-touch: `src/renderer/src/components/UsageDashboardCalendar.vue`, `src/renderer/src/components/UsageDashboardRankList.vue`, `src/renderer/src/components/UsageDashboard.vue`, `src/renderer/src/components/usage-dashboard-format.ts`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `tests/usage-dashboard-format.test.ts`, `CHANGELOG.md`, `docs/user/usage.md`, `design.md`
- produces: —
- consumes: day-tokens, token-colors
- acs: AC-9, AC-10, AC-11

The calendar's Tokens metric colors days by input + output + cache writes. Top models' hint reads "cost + tokens"
and its secondary line reads `{requests} · {tokens} tokens · {cached} cached`.

## Acceptance criteria

| id    | statement                                                                                                                            | proof                                                                                      | refines/inherits | covers   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ---------------- | -------- |
| AC-1  | Each snapshot day carries a token breakdown equal to the sum of that day's buckets.                                                  | test:tests/usage-bi-core.test.ts::daily tokens sum the day buckets                         | —                | R-1      |
| AC-2  | Each snapshot day carries per-model token breakdowns that add up to the day's total.                                                 | test:tests/usage-bi-core.test.ts::daily tokens split by model                              | AC-1             | R-1      |
| AC-3  | The KPI strip shows "Tokens today" as input + output + cache writes, with today's cache reads on the foot line.                      | capture:/usage-dashboard@default                                                           | —                | R-1, R-2 |
| AC-4  | The chart offers a Tokens metric whose bars stack input, output and cache write by default.                                          | capture:/usage-dashboard@tokens                                                            | —                | R-1, R-3 |
| AC-5  | Cache reads stay out of the token bars, axis and footer total until "Include cache reads" is ticked; the hover box still shows them. | test:tests/usage-dashboard-format.test.ts::token rows skip cache reads by default          | AC-4             | R-2      |
| AC-6  | Both splits honor the model filter chips: Model stacks by model, Token type sums `tokensByModel` over the visible models only.       | test:tests/usage-dashboard-format.test.ts::token rows honor the model filter               | AC-4             | R-1      |
| AC-7  | Every theme defines the four token-type colors, and `design.md` §9 lists them.                                                       | test:tests/usage-dashboard-theme-tokens.test.ts::every theme defines the token-type colors | —                | R-4      |
| AC-8  | Every new string exists in both `en.json` and `pt-BR.json`.                                                                          | script:npm run typecheck:web                                                               | —                | R-1      |
| AC-9  | The Activity calendar offers a Tokens metric, and a day's summary line includes its token count.                                     | capture:/usage-dashboard@calendar-tokens                                                   | —                | R-1, R-2 |
| AC-10 | Top models shows tokens and cached tokens on each row's secondary line, with a token-mix bar.                                        | capture:/usage-dashboard@default                                                           | —                | R-1, R-2 |
| AC-11 | The user guide's Usage page describes the token views and the cache-read checkbox, and the CHANGELOG has an entry.                   | record:changelog                                                                           | —                | R-1      |

## Open decisions

| id  | question                                                               | options                     | default    | status                       |
| --- | ---------------------------------------------------------------------- | --------------------------- | ---------- | ---------------------------- |
| D-1 | Do the headline token numbers include cache reads (R-2)?               | exclude + checkbox, include | exclude    | resolved: exclude + checkbox |
| D-2 | Which split does the Tokens chart open with (R-3)?                     | token type, model           | token type | resolved: token type         |
| D-3 | Do the token types get their own color tokens in `design.md` §9 (R-4)? | new tokens, reuse existing  | new tokens | resolved: four new tokens    |

## Amendments · Deviations

| date | kind | what changed | by  |
| ---- | ---- | ------------ | --- |
