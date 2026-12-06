# T543: OpenCode 2 as a second client (spike harness)

A standalone harness, not app code. It answers the gate question of the T545 RFC
(`docs/specs/T545-agent-adapter-layer.md`, §8): does the adapter interface hold for a
server-shaped provider? The write-up is `docs/studies/T543-opencode2-spike.md`.

| File             | What it is                                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- |
| `oc-adapter.mjs` | A minimal OpenCode 2 adapter: HTTP + SSE client of a shared server, mapping its events to Harnu's vocabulary (§5.2).  |
| `scenarios.mjs`  | The seven checks, with the vendor TUI as a client in a `tmux` PTY and the adapter as Harnu's client.                  |
| `mock-llm.mjs`   | A scripted OpenAI-compatible model. OpenCode still runs its real tools and permission engine; only the model is fake. |
| `oc-config.json` | Points OpenCode at the mock model and pre-authorizes edits (the setup check 7 needs).                                 |
| `tap.mjs`        | Appends every event of the server's stream to a JSONL file, for exploration.                                          |
| `run.sh`         | Starts an isolated server and the mock, runs the checks, stops both.                                                  |
| `results/`       | The report of the run the study quotes.                                                                               |

Run it with `./run.sh` (needs OpenCode 2.x at `~/.opencode/bin/opencode`, `tmux` and Node 22+). Everything it
writes is under `.work/` (or `$SPIKE_DIR`): its own XDG config, data, cache and state directories, its own server
on port 47811 and a throwaway git project. It never reads or changes the user's OpenCode config, data or
background service.
