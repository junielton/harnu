# Goldfish review

One fresh reviewer read the spec, the ADR, the mockup and the code with the critic and readiness
personas. Nothing was run in the app. Five findings were checked again in the code by the author.

## Reviewers

| reviewer | round | model   | status |
| -------- | ----- | ------- | ------ |
| critic   | 1     | session | ran    |

## Findings

| id   | reviewer | severity | finding                                                                         | disposition | evidence                                                             |
| ---- | -------- | -------- | ------------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------- |
| F-1  | critic   | Blocker  | Browsers would not return after a restart: main lists them from `helpers.json`. | fix         | S-1 reads the new file in main; AC-4, AC-25; ADR decision 2          |
| F-2  | critic   | Blocker  | Views could not open beside a session that stays on screen.                     | fix         | Tabs table, "Opened by the operator" and "Opened beside"; AC-29      |
| F-3  | critic   | Blocker  | An agent's tab could cover what the operator watches.                           | fix         | Tabs table, "Opened by an agent"; "Pane limits"; D-2; AC-27, AC-28   |
| F-4  | critic   | Blocker  | S-2 could not remove the Claude pane type within its files.                     | fix         | The type stays in S-2 and goes in S-6                                |
| F-5  | critic   | Blocker  | Ten proofs were in a folder CI never runs.                                      | fix         | All of them are under `tests/e2e/ci/`                                |
| F-6  | critic   | Major    | S-1 fails the changelog and user docs gates.                                    | fix         | S-1 names the two labels                                             |
| F-7  | critic   | Major    | Removing a folder left its layout behind.                                       | fix         | S-1 files, "Saved layout", AC-3                                      |
| F-8  | critic   | Major    | S-5 was asked to prove work of the Topbar slice.                                | fix         | AC-18 and AC-23 narrowed; AC-34 takes the menus                      |
| F-9  | critic   | Major    | Where keys go while a page is covered was not stated.                           | fix         | Fleet table, "Keyboard focus"; S-4 starts with the test; AC-17       |
| F-10 | critic   | Major    | "Visible" said nothing about views that cover the tabs.                         | fix         | The definition in Behaviour; AC-8, AC-14                             |
| F-11 | critic   | Major    | Voice and Return here also ask for the selected session.                        | fix         | "The focused session"; S-2 files; AC-8                               |
| F-12 | critic   | Major    | The mission shortcut died with the "no mission" pill.                           | fix         | Topbar table, "Mission pill"; AC-36                                  |
| F-13 | critic   | Major    | The system file dialog opens far from the project on Linux.                     | fix         | File… uses the Explorer search; AC-37                                |
| F-14 | critic   | Minor    | The approved Fleet screen draws answers to a question.                          | fix         | "Question card in the Fleet" names the difference                    |
| F-15 | critic   | Minor    | Two rules about clicking outside the panel disagreed.                           | fix         | Fleet table, "Closes"                                                |
| F-16 | critic   | Major    | Two slices were too large for one session.                                      | fix         | S-5 became S-5, S-6 and S-7; the footer left the Topbar slice as S-9 |
