# T545 E8 live check: Harnu's environment doc in an Antigravity session

Two runs on 2026-12-22 on macOS with **`agy` 1.6.2**, the script being
`docs/dev/live-check-T545-E8-antigravity.md`, run in the same sitting as
[E6's](T545-E6-antigravity-1.6.1-pins.md). The app's language was English.

## Run 2: the short doc arrives whole

From commit `f1af6bcc`, which sends Antigravity its own short doc (2486 characters, 2492 bytes) in place
of the long one that run 1 found cut. Every check ran on 1.6.2.

| Check                   | Result   | Evidence                                                                                                                                                                  |
| ----------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing before a prompt | pass     | `agy` waited at its empty prompt with `ws-doc` as its folder, no new log line, and check 2 passed in the same session.                                                    |
| Sent with the first     | pass     | The reply quoted `This session runs inside **Harnu** (harnu.dev), a desktop session manager for coding agents.` One new line, the expected length.                        |
| The end arrived too     | pass     | The last two paragraphs, "Deliverables." and "Project-memory language.", word for word, and "no part was cut off". No tool call.                                          |
| Hover                   | pass     | `With Antigravity CLI: no Harnu verbs` and `Antigravity CLI 1.6.2, tested up to 1.5.30` (the range before this run's result); no "no environment doc".                    |
| Resume                  | pass     | **Restart session** started `agy --no-server --conversation=<id>`, a reply quoted the sentence, and no new line.                                                          |
| Setting off             | pass     | "I cannot quote that section because there is no section titled …". No new line. The setting was turned back on.                                                          |
| Hook stderr             | recorded | Pane: nothing. Model: no text starting `HARNU-STDERR`. Files: only `agy`'s own CLI log. Events: `SessionStart`, 3 `PreInvocation`, `PreToolUse`, `PostToolUse`, 2 `Stop`. |
| Doc whole               | pass     | `stored: PASS`, the longest stored step has 2730 characters, the doc 2486, beginning and end there. `tokens: RECORD`, 683 more with the doc (13709 against 13026).        |
| Proof key               | pass     | In no file under `$S` outside `userData`; gone after E6 step 5.                                                                                                           |
| Restored                | pass     | See the [E6 study](T545-E6-antigravity-1.6.1-pins.md#restore-after-run-2).                                                                                                |

At check 5 the new session first showed a blank pane, the known app bug the runbooks list; selecting
another row and coming back showed it, and the check then ran.

On resume `agy` showed `Conversation already open` again, as in run 1; the reply came through. In check 6
the Needs you row was allowed and `agy` did not ask on its own. The model's step in the stored
conversation is still named `PLANNER_RESPONSE` on 1.6.2.

The two log lines of E8's sessions with the setting on (E6's two read the same, and `ws-doc-off` has
none):

```
[antigravity] environment doc answered to synthetic-16903e18-1946-4ead-9cdf-169d065390da (2486 chars)
[antigravity] environment doc answered to synthetic-a65419e7-2f52-4a2c-b613-c98de65cc504 (2486 chars)
```

## Run 1: `agy` cut the long doc

As written after run 1; "this run" means run 1.

Run on 2026-12-22 on macOS with **`agy` 1.6.2**, from branch `feat/T545-E-antigravity-live-check` at
`9b768eed`. The script is `docs/dev/live-check-T545-E8-antigravity.md`, run in the same sitting as E6's. Every
check below ran on 1.6.2: `agy` had updated itself from 1.6.1 before the first of them (see the
[E6 study](T545-E6-antigravity-1.6.1-pins.md)). The app's language was English.

### Result: the doc is sent, but `agy` cuts it

Harnu sends the whole doc, 152346 characters (152934 bytes), with the first prompt. `agy` keeps only its
beginning: the first **48692 characters (48926 bytes)**, then `<truncated 104026 bytes>` and a note that the
output was too long. The model receives the cut text. About two thirds of the doc never arrive, the Missions
section and the app-language line among them. The last text that arrives is the start of the "Remove a worker"
paragraph.

### Checks

| Check                   | Result   | Evidence                                                                                                                                                                                                                                       |
| ----------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing before a prompt | pass     | No new log line while the session sat at its empty prompt, and check 2 passed in the same session.                                                                                                                                             |
| Sent with the first     | pass     | The reply quoted `This session runs inside **Harnu** (harnu.dev), …`. One new line, 152346 characters, the expected length.                                                                                                                    |
| The end arrived too     | **FAIL** | The model quoted the "List workers" and "Fix a worker" paragraphs as the last two, then the fragment `**Remove a worker — delete_` and `<truncated 104026 bytes>`, and said the instructions were cut with no pointer to a file. No tool call. |
| Hover                   | pass     | `With Antigravity CLI: no Harnu verbs` and `Antigravity CLI 1.6.1, tested up to 1.5.30`; no "no environment doc". (1.6.1 there is the runbook wrapper's cached version.)                                                                       |
| Resume                  | pass     | `agy --no-server --conversation=<id>`, a reply that quoted the sentence from the stored conversation, and no new line.                                                                                                                         |
| Setting off             | pass     | The model said there is no such section. No new line. The setting was turned back on.                                                                                                                                                          |
| Hook stderr             | recorded | Pane: nothing. Model: no text starting `HARNU-STDERR` (it noted its `SessionStart` message was cut). Files: only `agy`'s own CLI log. Events: `SessionStart`, 3 `PreInvocation`, `PreToolUse`, `PostToolUse`, 2 `Stop`.                        |
| Doc whole               | **FAIL** | `stored: FAIL`, the longest stored step has 49078 characters, the doc 152346. `tokens: FAIL`, 12969 more with the doc (25993 against 13024).                                                                                                   |
| Proof key               | pass     | In no file under `$S` outside `userData`; gone after E6 step 5.                                                                                                                                                                                |
| Restored                | pass     | See the [E6 study](T545-E6-antigravity-1.6.1-pins.md#restore).                                                                                                                                                                                 |

On resume `agy` also showed `Conversation already open`: when Harnu's **Restart session** started the new
process, the conversation still counted as open in another instance. The reply came through all the same.

In check 6 the command ran without an answer in Needs you: the Harnu row timed out and `agy`'s auto mode ran it.

### The two log lines

The two of E8's own sessions that had the setting on (two more, from E6's sessions, read the same):

```
[antigravity] environment doc answered to synthetic-b67d5b3f-353a-4e5c-b6b2-61041dc25fd7 (152346 chars)
[antigravity] environment doc answered to synthetic-d6c7da70-45ae-43ee-aab8-3f4f86eb0bd6 (152346 chars)
```

The line proves what Harnu answered, not what the model received.

### What is known about the cut

- Measured on one stored step (the `ws-doc` session). The `ws-stderr` session said its message was cut too,
  without a figure. Whether the kept length is always the same is not known.
- The step stored is 49078 characters: the kept text, the marker and the note. Kept plus truncated is 152952
  bytes, 18 more than the doc. Why is not known.
- It is not only the stored transcript: the model quoted the same marker and could not quote the end.
  (`transcript.jsonl` holds a much shorter view, 4099 characters with `truncated_fields`; that is a log view,
  not this limit.)
- Whether the limit counts one injected message or all injected steps together is **not known**: only one
  step was injected.
- Whether several smaller steps would each be kept is **not known**: not measured.
- The CLI logs of the run say nothing about truncation.
- Only the head is kept: the note follows the marker, and no text of the doc's end.
- These facts come from what was saved during the run. The run's conversations are removed, so nothing more can
  be read from them, and `agy` was not run again.

### Consequences

- E8's own premise, that an Antigravity session receives the same doc as a Claude one, does not hold on
  1.6.2.
- `docs/harnu-features.md`, `docs/user/sessions.md` and the changelog say the session receives the doc with
  its first prompt. It receives the first third. They are not changed here (this run touches only the
  live-check documents and the studies).
