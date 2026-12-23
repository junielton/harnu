# Goldfish review

Author model: opus · reviewer model: sonnet
Persona files are read by a general-purpose sub-agent, so `CLAUDE.md` may reach the reviewer (D-9).

## Reviewers

| reviewer      | round | model  | status |
| ------------- | ----- | ------ | ------ |
| comprehension | 1     | sonnet | ran    |
| comprehension | 2     | sonnet | ran    |
| critic        | 1     | sonnet | ran    |
| readiness     | 1     | sonnet | ran    |
| readiness     | 2     | sonnet | ran    |
| readiness     | 3     | sonnet | ran    |

## Findings

| id   | reviewer      | severity | finding                                          | disposition  | evidence                                                                         |
| ---- | ------------- | -------- | ------------------------------------------------ | ------------ | -------------------------------------------------------------------------------- |
| F-1  | comprehension | Blocker  | `more` cannot be computed from unseen tabs only  | fix          | S-1 Geometry: a state table; `more` is scroll overflow, 1px                      |
| F-2  | comprehension | Major    | Scroll compensation: new or existing?            | fix          | S-1 "Keeping the tabs still"; AC-8 stubs, AC-11 measures                         |
| F-3  | comprehension | Major    | ACs assume the defaults of open decisions        | fix          | Open decisions says which text changes with another answer                       |
| F-4  | comprehension | Major    | When does an agent make an inactive session tab? | fix          | Goals, "When an agent's tab opens behind another"                                |
| F-5  | comprehension | Major    | "Seen" is not defined                            | fix          | Goals, "Words used here"; rule for scrolling out again                           |
| F-6  | comprehension | Major    | Pending opening on the active tab                | fix          | Rules: it is dropped                                                             |
| F-7  | comprehension | Major    | "Covered" and "on screen" are not defined        | fix          | Goals, "Words used here"; AC-10 adds the window focus                            |
| F-8  | comprehension | Major    | Captures name no theme and do not prove the x    | fix          | AC-11 names three themes and the measures                                        |
| F-9  | comprehension | Nit      | Band width and stops are ambiguous               | fix          | S-1 Drawing gives both                                                           |
| F-10 | comprehension | Nit      | Layers per end state                             | fix          | S-1 state table and Drawing                                                      |
| F-11 | comprehension | Nit      | Shine in progress when its tab changes           | fix          | Rules                                                                            |
| F-12 | comprehension | Nit      | Pending opening under reduced motion             | fix          | Rules: it is dropped                                                             |
| F-13 | comprehension | Nit      | Accessible name not given in AC-4                | fix          | AC-4 names the key                                                               |
| F-14 | comprehension | Nit      | Tab kinds not listed                             | fix          | Rules list them                                                                  |
| F-15 | comprehension | Nit      | Function names used without explanation          | fix          | S-1 says what each path is                                                       |
| F-16 | comprehension | Major    | No signal when the tab opens in a second group   | fix          | Goals: the new pane is the signal; G-1 and AC-1 say behind another               |
| F-17 | comprehension | Major    | A re-open does not trigger a replay              | fix          | S-1 Geometry: the waiting set is a trigger; later F-39 removed the replay        |
| F-18 | comprehension | Major    | When an entry leaves the waiting set             | fix          | S-1 Openings: when the shine starts                                              |
| F-19 | comprehension | Major    | Re-open of a tab seen before                     | fix          | Rules: it is marked again and shines                                             |
| F-20 | comprehension | Major    | Rules with no criterion                          | fix          | AC-1, AC-2, AC-6 and AC-9 extended                                               |
| F-21 | comprehension | Major    | Insertion inside the visible part                | fix          | Rules: only insertions out of sight keep the tabs still                          |
| F-22 | comprehension | Major    | When the active tab is scrolled into view        | fix          | S-1 Keeping the tabs still lists the three triggers                              |
| F-23 | comprehension | Major    | The new name could replace the session state     | fix          | S-1 Accessible name: it is added                                                 |
| F-24 | comprehension | Major    | When a session tab is behind another             | fix          | Goals: the same placement rule                                                   |
| F-25 | comprehension | Major    | Measures cannot be a capture                     | fix          | AC-13 added                                                                      |
| F-26 | comprehension | Nit      | Which kinds can be unseen                        | fix          | Goals and Rules list them                                                        |
| F-27 | comprehension | Nit      | Folder off screen undefined                      | fix          | Goals, On screen                                                                 |
| F-28 | comprehension | Nit      | Token value, mix and boot light undefined        | fix          | S-1 Drawing and R-1                                                              |
| F-29 | comprehension | Nit      | Shine under an end layer                         | fix          | S-1 Drawing: accepted                                                            |
| F-30 | comprehension | Nit      | AC-9 'neither' is vague                          | fix          | AC-9 reworded                                                                    |
| F-31 | comprehension | Nit      | Too narrow to split undefined                    | fix          | Goals: 280px                                                                     |
| F-32 | comprehension | Nit      | D-4 list incomplete                              | fix          | Open decisions                                                                   |
| F-33 | comprehension | Nit      | Spec path                                        | fix          | S-1 Order                                                                        |
| F-34 | critic        | Major    | A tab's width change is not a trigger            | fix          | S-1 Geometry; AC-6                                                               |
| F-35 | critic        | Major    | `windowLooks` is not reactive                    | fix          | S-1 The window                                                                   |
| F-36 | critic        | Major    | The dot is both in and out of the hidden slot    | fix          | S-1 Accessible name; AC-3                                                        |
| F-37 | critic        | Major    | AC-11 lacks the setup for a session tab          | fix          | AC-11: two groups, no session selected                                           |
| F-38 | critic        | Major    | The split case narrows R-1                       | escalate D-6 | Open decisions D-6; AC-10 scoped to tabs behind another                          |
| F-39 | critic        | Major    | A panel write could count as an opening          | fix          | Rules: an opening of a tab still unseen does not shine; S-1 Openings             |
| F-40 | critic        | Nit      | Restart against waiting                          | fix          | Rules: a shine never restarts                                                    |
| F-41 | critic        | Nit      | The push of visible tabs is unmeasured           | fix          | S-1 Keeping the tabs still: measure first                                        |
| F-42 | critic        | Nit      | Layer states and pointer events unproven         | fix          | AC-9                                                                             |
| F-43 | critic        | Nit      | AC-12 covers R-1                                 | fix          | AC-12 covers nothing                                                             |
| F-44 | readiness     | Blocker  | Open decisions do not gate the slice             | fix          | `gated-by: D-4, D-5, D-6`; the operator answers them at approval                 |
| F-45 | readiness     | Blocker  | AC-8 cannot pass in one of two branches          | fix          | Measured: the engine moves the tabs 96px, so one branch is left                  |
| F-46 | readiness     | Blocker  | Band over or under the tab's content             | fix          | S-1 Drawing: over, as in the mockup the operator chose                           |
| F-47 | readiness     | Blocker  | Does an active unseen tab light an end           | fix          | Rules, S-1 Geometry, AC-2: never                                                 |
| F-48 | readiness     | Major    | One scenario per file in the test helper         | fix          | S-1 Tests: the strip alone, without that helper                                  |
| F-49 | readiness     | Major    | No source path to land the spec from             | fix          | S-1 Order: the card gives it                                                     |
| F-50 | readiness     | Major    | A covered shine could restart                    | fix          | Rules: it is removed when the strip leaves the screen                            |
| F-51 | readiness     | Nit      | Does `--dur-enter` exist                         | fix          | It does: `themes.css`, 400ms                                                     |
| F-52 | readiness     | Nit      | Clipping on the tab itself                       | fix          | S-1 Drawing: its own box                                                         |
| F-53 | readiness     | Nit      | Reactive value when hidden                       | fix          | S-1 The window                                                                   |
| F-54 | readiness     | Nit      | Dot size                                         | fix          | G-3: 6px                                                                         |
| F-55 | readiness     | Nit      | Where the captures go                            | fix          | AC-11: the PR's description                                                      |
| F-56 | readiness     | Nit      | AC-4 wording                                     | fix          | AC-4: the text of the key                                                        |
| F-57 | readiness     | Blocker  | The tooltip does not name every session state    | fix          | S-1 Accessible name, AC-4: the tooltip stays as it is today                      |
| F-58 | readiness     | Blocker  | No mechanism for the idle dot                    | fix          | S-1 The dot: `RowGlyph` `idle` is replaced by the same 6px dot in `TabStrip.vue` |
| F-59 | readiness     | Blocker  | First visible tab undefined                      | fix          | S-1 Keeping the tabs still: the first tab in view                                |
| F-60 | readiness     | Major    | A focused browser page blurs the window          | fix          | Goals: accepted, the shine waits; AC-11 needs the focus                          |
| F-61 | readiness     | Major    | `--dur-enter` may not exist                      | fix          | It exists: `themes.css` line 84, 400ms                                           |
| F-62 | readiness     | Nit      | The active tab is not a trigger                  | fix          | S-1 Geometry                                                                     |
| F-63 | readiness     | Nit      | The slice depends on Goals                       | fix          | S-1 says Goals are part of it                                                    |
