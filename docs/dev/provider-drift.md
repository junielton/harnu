# Provider drift: the contract and the drift watcher

Claude Code ships roughly every week. Harnu passes it flags, runs some of its subcommands and
subscribes to its hooks; when a release drops or renames one of those, Harnu must lose a feature,
not break. Three layers carry that
([spec §5.11](../specs/T545-agent-adapter-layer.md#511-provider-drift), T545 C7):

1. **In the app, a probed manifest.** The adapter reads the installed CLI's help pages and turns
   off each capability whose flag or subcommand is gone.
2. **In the repo, a contract per provider.** `src/main/providers/claude/contract/` holds what Harnu
   depends on (the declared usage), a snapshot of the tested release's surface, and the golden
   corpus. A test checks them on every PR.
3. **In CI, a daily drift watcher.** `.github/workflows/provider-drift.yml` compares the latest
   release with the snapshot and files an issue when something changed.

## The probed manifest

`src/main/providers/claude/probe.ts`. The adapter's `probe()` starts from the static defaults
(ADR-0028 §9) and only ever switches things off:

| Gone from the installed CLI                               | Switched off                                  |
| --------------------------------------------------------- | --------------------------------------------- |
| `--session-id`                                            | `mintsSessionId`                              |
| `--resume`                                                | `resume`, `fork`                              |
| `--fork-session`                                          | `fork`                                        |
| `-p`, `--output-format`                                   | `headless`                                    |
| `--tools`                                                 | `toolRestriction` (to `none`), its exactness  |
| `--strict-mcp-config`                                     | `toolRestrictionExact`                        |
| `--append-system-prompt`                                  | `instructionInjection` (to `none`)            |
| `--mcp-config`                                            | `mcpRegistration` (to `none`)                 |
| `--effort`                                                | `launch.effort`                               |
| `--permission-mode`                                       | `launch.postures` (to none)                   |
| `--plugin-dir`, `plugin`, `plugin list`/`test`/`validate` | the companion mod, bundled skills, mods audit |

The mapping lives in `contract.ts` (each declared item's `gates`). It also sets `cliVersion` and
`withinTestedRange`: false when the installed version is outside `CLAUDE_TESTED_RANGE`.

**Cost** ([performance contract](performance-contract.md) P10 to P12). Two help runs, through the
spawn runner, once per CLI binary and version. The result is kept in
`<userData>/provider-manifests.json`, keyed by binary, version and a fingerprint of the declared
usage, so a boot with the same CLI runs no process, and a contract change re-probes once. The probe
is warmed 15 seconds after boot (`warmProviderManifests` in `src/main/adapter-registry.ts`). A probe
that fails or reads an empty help page keeps the defaults and is not stored, so the next boot tries
again.

## The contract

`src/main/providers/claude/contract/`, see its README. When you make Harnu pass a new flag, run a new
subcommand or subscribe to a new hook, **add it to `contract.ts`**; `tests/claude-contract.test.ts`
fails when the adapter, the launch options (`claude-args.ts`), the headless runner
(`claude-headless.ts`) or the hook installer uses something undeclared, and when something declared
is missing from `surface.json`. A flag the CLI accepts but does not list in `--help` is declared with
`listed: false`; nothing can check it.

## The drift watcher

`.github/workflows/provider-drift.yml`, daily at 06:23 UTC and on demand (Actions → Provider drift →
Run workflow). It is not a required check and never runs on a pull request.

1. The `probe` job installs `@anthropic-ai/claude-code@latest` and `@anthropic-ai/claude-agent-sdk@latest`
   outside the checkout, and runs `scripts/provider-drift/claude-drift.ts check`. The script runs the CLI
   with an empty temporary HOME and the auto-updater off, so it reads no account and no settings, and
   compares the result with `surface.json`.
2. The run page shows `summary.md`; the full report (`surface.json`, `diff.json`, `summary.md`,
   `issues.json`) is kept as the `claude-drift` artifact for 30 days.
3. The `report` job files the issues. It runs on the daily schedule, and on a hand run (Actions →
   Run workflow) only when its `file-issues` input is turned on, so a test run files nothing:

| What changed                                 | Result                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------ |
| Something in the declared usage is gone      | `provider-break` issue: what, where Harnu uses it, what the probe switches off |
| Something was added                          | `provider-new-capability` issue: the new options, commands, hook events        |
| Something outside the declared usage is gone | No issue; listed in the run summary                                            |

At most one issue per kind and drift. The diff is always against the same snapshot, so every release
until it is refreshed shows the same items; each issue body carries a hidden fingerprint of them, and an
issue with that label and fingerprint, open or closed, is not filed again. A later release with the same
drift files nothing, and closing an issue is final until the drift itself changes (something else is
added or dropped).

**No secrets.** The workflow uses only the run's own token. The job that runs code downloaded from npm
has a read-only token and no stored git credentials; only the `report` job, which runs nothing
downloaded, may write issues.

## Handling a drift issue

- **`provider-break`.** Find what replaced the item (the release notes, `claude --help`). Fix the code
  that passes it, update `contract.ts`, then refresh the snapshot (below). If the capability is really
  gone, leave it out of the declared usage: the probe keeps the feature off for that version.
- **`provider-new-capability`.** Decide whether Harnu wants it. Either way, refresh the snapshot so the
  next run compares against the new release, and raise `CLAUDE_TESTED_RANGE.max` once you have checked
  the release against the corpus.

## Refreshing the snapshot

```bash
npx vite-node scripts/provider-drift/claude-drift.ts -- capture \
  --bin "$(command -v claude)" \
  --sdk <the matching @anthropic-ai/claude-agent-sdk package dir> \
  --out src/main/providers/claude/contract/surface.json
npx prettier --write src/main/providers/claude/contract/surface.json
```

Get the SDK with `npm pack @anthropic-ai/claude-agent-sdk@<version>` and unpack it; its `package.json`
names the Claude Code version it matches (`claudeCodeVersion`). Then set `CLAUDE_TESTED_VERSION` and
`CLAUDE_TESTED_RANGE` in `contract.ts` and run `npx vitest run tests/claude-contract.test.ts`.

A fresh golden corpus is a separate, manual step (`src/main/providers/claude/contract/corpus/README.md`):
it needs a logged-in CLI and costs a few model calls.

## Copilot CLI

Copilot CLI has the same three layers since T545 D1, with two differences: it is closed source, and
its help names no hook list.

- **Contract.** `src/main/providers/copilot/contract/` (see its README). `contract.ts` declares the
  flags the adapter passes, the `plugin` command whose plugin system loads Harnu's hook plugin, and the
  hook events that plugin subscribes to. Copilot's help lists no hooks, so the hook events are never
  compared automatically. It also declares the `settings.json` keys the config tab edits (T545 D5): they
  are read from `copilot help config`, so a key Copilot drops is a `provider-break` with a `config` row. `COPILOT_BEHAVIOUR_PINS` records what Harnu relies on that the vendor does not
  document, or documents differently (for example, that a command `preToolUse` hook that exits non-zero
  denies the call but one that times out lets it run). `tests/copilot-contract.test.ts` checks the
  declared usage against `surface.json`, and checks that the snapshot is exactly what the committed help
  pages in `tests/fixtures/copilot/` parse to.
- **Watcher.** The `probe-copilot` job installs `@github/copilot@latest` and runs
  `scripts/provider-drift/copilot-drift.ts check` with an empty HOME and `COPILOT_HOME` and
  `COPILOT_AUTO_UPDATE=false`; it never signs in. Besides the help pages, it starts one interactive
  session under a pseudo-terminal (`python3`'s `pty`) and checks the session lock the adapter's
  liveness rests on (`session-state/<id>/inuse.<pid>.lock`: claimed at spawn, removed at exit). A
  release that breaks it files a `provider-break` with a `behaviour` row, and `session-lock.json` in
  the report holds what the probe saw. Its report is the `copilot-drift` artifact, and the
  same `report` job files its issues. If one provider's probe fails, the other provider's issues are
  still filed.
- **Raising the tested range.** Re-run the pins by hand with a signed-in CLI and an isolated
  `COPILOT_HOME` (never your own `~/.copilot`), following
  [the A4 study](../studies/T545-A4-copilot-cli-checks.md). Then refresh the snapshot and the fixtures,
  and set `COPILOT_TESTED_VERSION` and `COPILOT_TESTED_RANGE`:

```bash
npx vite-node scripts/provider-drift/copilot-drift.ts -- capture --bin "$(command -v copilot)"
COPILOT_HOME="$(mktemp -d)" COPILOT_AUTO_UPDATE=false COLUMNS=80 copilot --help \
  > tests/fixtures/copilot/help-<version>.txt
COPILOT_HOME="$(mktemp -d)" COPILOT_AUTO_UPDATE=false COLUMNS=80 copilot plugin --help \
  > tests/fixtures/copilot/help-plugin-<version>.txt
COPILOT_HOME="$(mktemp -d)" COPILOT_AUTO_UPDATE=false COLUMNS=80 copilot help config \
  > tests/fixtures/copilot/help-config-<version>.txt
npx prettier --write src/main/providers/copilot/contract/surface.json
npx vitest run tests/copilot-contract.test.ts
```

## Antigravity CLI

The Antigravity CLI (`agy`) has had the same three layers since T545 E2. Four things set it apart:
it is closed source, it ships nearly every day, it updates its own binary in place at launch with
no switch to stop it (E0, P-13), and its help lists neither hooks nor settings keys.

- **Behind the flag, hidden while off.** The adapter (`src/main/providers/antigravity/`) launches
  nothing yet (E3 adds that). It is registered with `listedWhenOff: false`, so while
  `experimentalClients` does not name `antigravity` it is not listed anywhere: there is no row in
  Settings → Clients, no install check, and the id reads as unknown. To work on it, start Harnu
  with `HARNU_EXPERIMENTAL_CLIENTS=antigravity`.
- **Probed manifest.** `probe.ts` starts from defaults with every gated capability off, and only
  ever switches more off: `--conversation` gates `resume`, `--effort` gates `launch.effort`, and
  `--mode` and `--dangerously-skip-permissions` gate `launch.postures`. Since `agy` replaces its
  binary in place, the probe is keyed by the binary's stamp (path, size and mtime), not by a version
  cached for the process. Each probe costs one async `stat`. An unchanged stamp runs no process; a
  new one runs `agy --version` and `agy --help` once and stores the result under the `antigravity`
  key of `provider-manifests.json`. E3 calls `probe()` at each launch.
- **Contract.** `src/main/providers/antigravity/contract/` (see its README). `contract.ts`
  declares the flags the adapter will pass, the `changelog` command, the hook events E0 saw fire
  (observation only), the `--settings` keys (for the record) and `ANTIGRAVITY_BEHAVIOUR_PINS`.
  Those pins are A6 checks 5 to 8 and 12, the E0 fail-open matrix and reply table, and the
  missing `SessionStart` on resume. `tests/antigravity-contract.test.ts` checks the declared usage
  against `surface.json`, and checks that the snapshot is exactly what the committed help pages in
  `tests/fixtures/antigravity/1.6.2/` parse to. Each declared hook event has a scrubbed payload,
  recorded on 1.5.30, in `tests/fixtures/antigravity/1.5.30/hooks/`.
- **Watcher (plan D-9).** The `probe-antigravity` job downloads the vendor's installer script
  (`https://antigravity.google/cli/install.sh`, from the vendor README; the vendor publishes no
  checksum). It hashes the script first, then runs it under a scratch `HOME` with `--dir
"$HOME/.local/bin"`, lists the files it wrote there, and fails loudly if the install fails or `agy` is
  not found afterwards. The script takes only `-d/--dir` and `-h/--help`; the README's `--skip-path` and
  `--skip-aliases` belong to `agy install`, and the script refuses them. Then
  `scripts/provider-drift/antigravity-drift.ts check` runs. It runs a copy of the binary, under a
  scratch `HOME` and an otherwise empty environment, stdin closed and a 20 s limit per run, and
  never signs in. It reads `--version`, `--help`, and the help of `conversations`, `mcp` and
  `plugin`. A page that parses to nothing fails the job rather than filing a break. Besides the
  usual report, its `antigravity-drift` artifact holds `install.json` (the installer's URL and
  SHA256, the binary's SHA256 and the version) and `changelog.txt` (`agy changelog`, raw).
  `changelog.txt` is where the behaviour changes the surface diff cannot see are found. The same
  `report` job files the issues.
- **Raising the tested range (plan D-8).** `max` may move to a new patch release once its drift
  report is clean. To move past a minor version, the behaviour pins must first be re-checked by
  hand with a signed-in CLI, and only with the operator's OK (plan D-10): list `~/.gemini` before
  the run, and remove what the run added after it. Then refresh the snapshot and the fixtures, and
  set `ANTIGRAVITY_TESTED_VERSION` and `ANTIGRAVITY_TESTED_RANGE`:

```bash
npx vite-node scripts/provider-drift/antigravity-drift.ts -- capture --bin "$HOME/.local/bin/agy"
# The help pages, each from a copy of the binary under a scratch HOME (as the script runs it):
#   tests/fixtures/antigravity/<version>/help.txt, help-conversations.txt, help-mcp.txt,
#   help-plugin.txt and version.txt
npx prettier --write src/main/providers/antigravity/contract/surface.json
npx vitest run tests/antigravity-contract.test.ts
```
