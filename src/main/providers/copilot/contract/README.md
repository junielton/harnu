# Copilot CLI's contract

What Harnu depends on in Copilot CLI, and the evidence that the installed CLI still has it
([spec §5.11](../../../../../docs/specs/T545-agent-adapter-layer.md#511-provider-drift),
[ADR-0028 §8 and §9](../../../../../docs/adr/0028-agent-adapter-seam.md),
[the A4 study](../../../../../docs/studies/T545-A4-copilot-cli-checks.md)). Contributor guide:
[`docs/dev/provider-drift.md`](../../../../../docs/dev/provider-drift.md#copilot-cli).

| File              | What it is                                                                                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contract.ts`     | The tested version and range, the **declared usage** (flags, commands and hook events, with where each is used and which capability it gates), and the behaviour pins. |
| `surface.json`    | The surface of the tested version: the options and commands of `copilot --help` and `copilot plugin --help`. Written by the drift script.                              |
| `surface.ts`      | Pure parsing of Copilot's help pages; the comparison itself is `../../contract/surface-core.ts`, shared with Claude.                                                   |
| `drift-report.ts` | The shared drift reporter, bound to Copilot.                                                                                                                           |

## The limit

Copilot is closed source: the snapshot is observation only, and the vendor promises none of it. Its
help lists no hook events, so a hook that disappears or changes its payload is not caught
automatically. The behaviour pins in `contract.ts` name each such dependency with its evidence. A
maintainer re-checks them by hand, with a signed-in CLI and an isolated `COPILOT_HOME`, before raising
the tested range.
