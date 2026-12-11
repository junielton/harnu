# Usage limits by provider — what the popover must handle (2026-12-09)

Synthesis of four research passes (web, first-party docs where possible). "inferred" marks
anything no official page confirmed.

## 1. The matrix

| Provider                                                               | Windows                                                               | Unit                                | At the limit                                 | Local read                                                                                   |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Claude Pro / Max                                                       | 5h (starts at first message) + weekly (fixed per account)             | %                                   | continues on usage credits if on             | statusLine `rate_limits.five_hour/seven_day`                                                 |
| Claude Ultra                                                           | weekly only (5h removed after verification)                           | %                                   | credits                                      | statusLine `seven_day`                                                                       |
| Claude Team / Enterprise seat                                          | 5h + weekly per seat; may reach the CLI as 5h only (inferred)         | %                                   | credits, admin-capped                        | statusLine, maybe partial                                                                    |
| Claude gateway with spend limit                                        | daily / weekly / monthly, set by admin                                | % + $                               | blocked or warned                            | `rate_limits.spend_limit` (can exceed 100)                                                   |
| Claude API key / Bedrock / Vertex / usage-based Enterprise             | none                                                                  | $ estimate                          | pay as you go                                | `cost.total_cost_usd` only (resets on /clear)                                                |
| Codex Plus / Business                                                  | primary + secondary, read `window_minutes` (usually 5h + weekly)      | % (can exceed 100)                  | buy credits; turn may finish                 | rollout `token_count.rate_limits` in ~/.codex/sessions, app-server `account/rateLimits/read` |
| Codex Pro                                                              | no 5h; weekly                                                         | %                                   | credits                                      | same                                                                                         |
| Codex Enterprise flexible                                              | none; credits or USD                                                  | credits / $                         | workspace budget                             | `credits`, `individual_limit`, `spend_control_reached`                                       |
| Antigravity CLI (`agy`, replaced Gemini CLI 2026-06-18) Free / AI Plus | weekly, per model group                                               | opaque %                            | blocked until reset                          | `agy usage --json`                                                                           |
| agy AI Pro / Ultra                                                     | 5h + weekly, per model group                                          | opaque %                            | optional credit overage                      | same, `/credits`                                                                             |
| Legacy Gemini CLI                                                      | requests/day + requests/min, no reset time published                  | count                               | hard stop, Pro→Flash fallback                | `/stats` only                                                                                |
| Copilot (all plans)                                                    | calendar month, resets 1st 00:00 UTC                                  | AI credits (1 = $0.01), base + flex | admin budget can hard-stop; org pools shared | web only; no confirmed local/API read                                                        |
| Cursor                                                                 | weekly pool (new plans) or monthly $ pools (legacy) + prepaid balance | $ / multiples                       | prepaid credit or on-demand                  | dashboard; Teams Admin API (unverified — docs redirect oddly)                                |

## 2. What the UI must survive

- **Any subset of windows.** 5h only, weekly only, both, spend limit only, none. Never hardcode
  "primary = 5h": read the window length.
- **Over 100% is not "blocked"** when credits are on (Claude, Codex, agy). Show "on credits".
- **Blocked by admin** is its own state (Copilot budgets, Codex spend control, Claude gateway).
- **Several meters per provider:** agy per model group, Claude per-model buckets, Codex
  `rateLimitsByLimitId`.
- **Money vs percent:** Copilot and Cursor are money pools; Claude/Codex/agy are percentages.
- **Counts with no reset time** (legacy Gemini): a bar, never a pace chart.
- **Shared allowance:** Claude and Codex usage moves without local activity (web/desktop use).
  Always show staleness.
- **Resets move:** Claude 5h starts at first message; Codex "banked reset" moves the weekly date.
  Key on `resets_at`, never compute it.
- **Cost is an estimate**, not the bill. Label it.
- **Unknown / managed** (Workspace agy, org-pooled Copilot, API keys) is a valid row, not an error.

## 3. One normalized meter model

Every provider reduces to a list of meters, each one of:

| Kind     | Shape                                         | Pace chart?          |
| -------- | --------------------------------------------- | -------------------- |
| window   | `% used`, `resetsAt`, `windowMinutes`         | yes                  |
| pool     | `used`, `limit`, unit `$`/credits, `resetsAt` | yes (monthly/weekly) |
| count    | `used`, `limit`, no reset                     | no, bar only         |
| balance  | amount left, maybe expiry                     | no, number only      |
| estimate | `$` spent locally                             | no, text             |

Plus a provider-level `status`: ok · stale · on-credits · blocked-by-admin · unavailable(reason).

## 4. Layout implication

- One section per provider that has a live tab; the rest stay folded.
- The pace chart goes to the **tightest meter** (furthest ahead of pace), whichever provider and
  window that is — 7d for one user, 5h for another, a monthly Copilot pool for a third.
- Every other meter is a compact row: label · bar or number · reset.
- Fleet cost stays a separate, provider-neutral line, labeled as an estimate.
