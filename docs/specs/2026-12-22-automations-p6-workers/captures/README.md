# Captures: AC-26 and AC-27

Taken on 2026-12-24 in the browser preview (`npm run dev:browser`): the real renderer with sample
data, no main process, headless Chromium. They prove how the screens look, not that a worker runs;
that is the live check (AC-33, AC-34).

Commit `87658bc3c`, except `detail-w800-pt-BR-dark.png` (`8e0d2aec6`). A later pass changed small
things they still show: the day column of finished rows, the length of durations and the checkboxes.

| File                                                  | Shows                                             |
| ----------------------------------------------------- | ------------------------------------------------- |
| `overview-all-dark.png`                               | AC-26: worker cards in each state, Needs you rows |
| `overview-empty-line-dark.png`                        | AC-26: the empty line                             |
| `overview-finished-dark.png`                          | AC-26: "Finished this week"                       |
| `detail-default-dark.png`, `detail-default-light.png` | AC-27: asleep                                     |
| `detail-working-dark.png`                             | AC-27: working                                    |
| `detail-needs-you-dark.png`                           | AC-27: needs you                                  |
| `detail-limit-dark.png`                               | AC-27: limit reached                              |
| `detail-stopped-dark.png`                             | AC-27: stopped                                    |
| `detail-done-dark.png`                                | AC-27: finished                                   |
| `detail-w800-pt-BR-dark.png`                          | the header at the smallest window                 |
| `dialog-handoff-dark.png`                             | the dialog, prefilled by a hand-off               |
