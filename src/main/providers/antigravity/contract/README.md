# Antigravity CLI's contract

What Harnu depends on in the Antigravity CLI (`agy`), and the evidence that the installed CLI still
has it ([spec §5.11](../../../../../docs/specs/T545-agent-adapter-layer.md#511-provider-drift),
[ADR-0028 §8 and §9](../../../../../docs/adr/0028-agent-adapter-seam.md),
[the A6 study](../../../../../docs/studies/T545-A6-antigravity-cli-checks.md), the E0 probes of
1.5.30 in `docs/studies/T545-E0-antigravity-probes.md`, and the signed-in re-check of the pins on 1.6.2
in `docs/studies/T545-E6-antigravity-1.6.1-pins.md`). Contributor guide:
[`docs/dev/provider-drift.md`](../../../../../docs/dev/provider-drift.md#antigravity-cli).

| File              | What it is                                                                                                                                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contract.ts`     | The tested version and range, the **declared usage** (the flags, the `changelog` command, the hook events and the `--settings` keys, with where each is used and which capability it gates), and the behaviour pins. |
| `surface.json`    | The surface of the tested version: the options and commands of `agy --help` and the commands of `agy conversations`, `agy mcp` and `agy plugin`. Written by the drift script.                                        |
| `surface.ts`      | Pure parsing of `agy`'s Go-flag help pages; the comparison itself is `../../contract/surface-core.ts`, shared with Claude and Copilot.                                                                               |
| `drift-report.ts` | The shared drift reporter, bound to Antigravity.                                                                                                                                                                     |

## The limit

`agy` is closed source, released nearly every day, and it updates itself in place at launch with no
switch to stop it. The snapshot is observation only: the vendor promises none of it. Its help lists
no hook events and no settings keys, so a hook that disappears or changes its payload, or a reply
whose meaning changes (three did between 1.5.25 and 1.5.30), is not caught by the surface diff. The
behaviour pins in `contract.ts` name each such dependency with its evidence. A maintainer re-checks
them by hand, with a signed-in CLI and with the operator's OK (plan D-10), before raising the tested
range past a minor version. The drift watcher saves `agy changelog` beside each report, so the
behaviour changes the surface cannot show are one file away.
