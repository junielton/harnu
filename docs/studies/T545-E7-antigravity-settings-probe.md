# T545 E7: what `agy --settings` accepts (signed out)

Measured 2026-12-21 on macOS with `agy` 1.6.1. It answers P-12 of the Antigravity adapter plan for
the config tab and the Ask posture (plan decisions E7-1 and E7-2).

## How it was run

A copy of the binary, a scratch `HOME`, the auto-updater off, an empty `PATH` (so no browser can
open), stdin closed. `agy` checks `--settings` before sign-in, so a signed-out run can test it.

```bash
env -i HOME="$SCRATCH/home" PATH="$SCRATCH/empty" AGY_CLI_DISABLE_AUTO_UPDATE=1 \
  "$SCRATCH/bin/agy" --settings='<json>' --print=hi </dev/null
```

"Accepted" means the run got past the check and stopped at `Authentication required`.

## Results

| `--settings` argument                                       | Result                                                                                                     |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `{"agentMode":"","toolPermission":"request-review"}` (E7-1) | accepted                                                                                                   |
| the eleven editable keys, each with a listed value          | accepted                                                                                                   |
| `{"permissions":{…},"trustedWorkspaces":[…]}`               | accepted                                                                                                   |
| `{"bogusKey":1}`                                            | `unknown setting "bogusKey"`                                                                               |
| `{"agentMode":"nope"}`                                      | `invalid value for setting "agentMode": … unrecognized value "nope"`                                       |
| `{"colorScheme":"my-custom"}`                               | `invalid value for setting "colorScheme": … unrecognized value "my-custom"`                                |
| `{"historySize":-2}`                                        | `… value -2 is invalid (must be >= -1), using default`                                                     |
| `{"notifications":"yes"}`                                   | `invalid value for setting "notifications": … invalid value "yes"`                                         |
| `{"hooks":{}}`                                              | `unknown setting "hooks"`                                                                                  |
| `{"effort":"low"}`                                          | `unknown setting "effort"` (effort is a launch flag only)                                                  |
| `{"sharedServer":false}`                                    | `invalid value for setting "sharedServer": … invalid value false` (the key is known; `false` is not valid) |
| `[1]`                                                       | read as a file path: `reading --settings file: open [1]: no such file or directory`                        |

The vendor's schema allows a custom `colorScheme` name, but `agy` 1.6.1 refuses one here. So the
config tab offers the nine named schemes, and keeps any other value already in the file.

## The real home

`find ~/.gemini -newer <stamp>` printed nothing after the runs above, and the installed binary's
size and modification time did not change.

Two `--version` runs of the copied binary used the operator's real `HOME` by mistake (the auto-updater
was not switched off for them). The same `find`, run again after the second one, printed nothing.
