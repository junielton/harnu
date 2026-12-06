# Claude Code's contract

What Harnu depends on in Claude Code, and the evidence that the installed CLI still has it
([spec §5.11](../../../../../docs/specs/T545-agent-adapter-layer.md#511-provider-drift),
[ADR-0028 §8 and §9](../../../../../docs/adr/0028-agent-adapter-seam.md)). Contributor guide:
[`docs/dev/provider-drift.md`](../../../../../docs/dev/provider-drift.md).

| File              | What it is                                                                                                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contract.ts`     | The tested version and range, and the **declared usage**: every flag, subcommand and hook event Harnu passes or subscribes to, with where it is used and which manifest capability it gates.            |
| `surface.json`    | The surface of the tested version: the options and commands of `claude --help` and `claude plugin --help`, and the hook events the Agent SDK of the same release declares. Written by the drift script. |
| `surface.ts`      | Pure parsing and diffing: help pages and `sdk.d.ts` to a surface, a surface against the declared usage, and one surface against another.                                                                |
| `drift-report.ts` | The words of the drift watcher's summary and issues.                                                                                                                                                    |
| `corpus/`         | The T542 golden corpus: a scrubbed Claude Code capture and the snapshots of the derivations over it. See its README.                                                                                    |

## Who reads it

- **The app.** `../probe.ts` reads the installed CLI's help pages once per CLI version and switches
  off every capability whose declared flag or subcommand is gone. The result is kept in
  `<userData>/provider-manifests.json`.
- **Every PR.** `tests/claude-contract.test.ts` checks that the declared usage is in
  `surface.json` and that the adapter, the launch options, the headless runner and the hook
  installer use nothing undeclared. `tests/golden-corpus.test.ts` runs the corpus.
- **Every day.** `.github/workflows/provider-drift.yml` installs the latest Claude Code and
  compares its surface with `surface.json`.

## The limit

A surface diff catches a flag, command or hook that disappeared. It does not catch a behaviour
change, such as a hook that still fires with a different payload. Only the corpus catches that,
and a fresh corpus needs a logged-in CLI, so it is captured by hand (see `corpus/README.md`).
