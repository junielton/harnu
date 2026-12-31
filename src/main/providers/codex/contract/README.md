# Codex CLI's contract

What Harnu depends on in Codex CLI (`codex`), and the evidence that the installed CLI still has it
([spec §5.11](../../../../../docs/specs/T545-agent-adapter-layer.md#511-provider-drift),
[ADR-0028 §8 and §9](../../../../../docs/adr/0028-agent-adapter-seam.md),
[the F1 spike](../../../../../docs/studies/T545-F1-codex-app-server-spike.md)).

| File              | What it is                                                                                                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contract.ts`     | The tested version and range, the **declared usage** (flags, commands, hook events and protocol methods, with where each is used) and the behaviour pins. |
| `surface.json`    | The surface of the tested version: options and commands from the help pages, and the method names of the app-server's JSON Schema.                        |
| `surface.ts`      | Pure parsing of the clap help pages and the schema, and the comparison with the contract.                                                                 |
| `drift-report.ts` | The shared drift reporter, bound to Codex.                                                                                                                |

## Regenerating the snapshot

Run the version to record with `HOME` and `CODEX_HOME` pointing at empty scratch folders, never at
your own `~/.codex` (Codex writes under its home even for `--version`):

```sh
codex --version                    > version.txt
codex --help                       > help.txt
codex app-server --help            > help-app-server.txt
codex exec --help                  > help-exec.txt
codex resume --help                > help-resume.txt
codex app-server generate-json-schema --out schema
```

Copy the five text files and `ClientRequest.json`, `ServerRequest.json` and
`ServerNotification.json` into `tests/fixtures/codex/<version>/`, then build `surface.json` from them
with `buildCodexSurface`.

`max` is raised only after a maintainer reads that version's drift report, and past a minor version
only after the behaviour pins are re-checked with the F1 harness (`evals/t545-codex/`). The pins and
the recorded transcripts were made on 0.174.0; on 0.180.0 the transcripts' messages were checked
against the protocol schema, and the pins were not re-run.
