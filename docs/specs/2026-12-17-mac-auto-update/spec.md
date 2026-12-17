---
status: approved
date: 2026-12-17
tier: medium
card: T89
---

# Apply updates automatically on signed macOS builds

## Problem

On macOS, Harnu finds a new version but only links to the release page. The reason was that the build was not
signed. T88 (PR #646) signs, notarizes and staples it, so that reason goes away. Two things still block an
automatic update: the build has no `zip`, which the macOS updater needs, and `usesManualUpdateFlow` returns
`true` for every Mac.

After this change, a signed Mac build downloads the update itself and shows "Update ready, Restart now", as the
Linux AppImage does.

**Start from `main` after #646 merges.** Both change the same files. File names below that come from T88 are as
they are in that PR at `c00eb6bd`.

**Rollout.** The manual flow lives in the app people already have. Everyone needs one more manual download: the
first release that contains this card. If that is also the first signed release, it is the only one. The release does
not have to wait for this card, though the two will probably ship together.

### Decision 1: how the app knows it can update itself

Harnu reads its own signature at startup. The flow is automatic on macOS only when both of these are true:

1. **The running app has a Developer ID signature.** Run
   `/usr/bin/codesign -dv --verbose=2 <path of the running .app>` with `execFile` and a 5-second timeout. The output
   (on stderr) must have an `Authority=Developer ID Application:` line and a `TeamIdentifier` other than `not set`.
2. **The app is not on a read-only volume** (Decision 2).

Anything else, including a timeout or output that cannot be parsed, means the manual flow.

Why the signature and not a flag written at build time: Squirrel.Mac, the macOS component that installs the update,
accepts it only if it satisfies the running app's _designated requirement_. Checked on a real Mac, 2026-12-17:

| Build                      | Designated requirement                           | Can a newer version satisfy it? |
| -------------------------- | ------------------------------------------------ | ------------------------------- |
| Ad-hoc (0.3.49 as shipped) | `cdhash H"…"`, the hash of that exact build      | No, never                       |
| Developer ID               | the app's identifier plus the certificate's team | Yes, if the same team signs it  |

Also tested with the updater itself, 2026-12-17: an ad-hoc app running Electron 45's `autoUpdater` was offered a newer
ad-hoc build and refused it with "code failed to satisfy specified code requirement(s)". It accepted only an identical
copy of itself.

So the signature is what decides, and reading it also covers an app somebody signed again after the build. The read
took about 10 ms.

One consequence for the docs: **a release signed by a different Apple team cannot update existing installs.**
Renewing the certificate within the same team is fine.

### Decision 2: running from the dmg or another read-only place

Use the manual flow. Squirrel.Mac refuses with "Cannot update while running on a read-only volume", but only after
Harnu has downloaded the whole update (about 140 MB), so Harnu checks first.

The check is `fs.access(<folder that holds the .app>, W_OK)`, and **only the error `EROFS` counts as read-only**. A
mounted read-only disk image returned `EROFS` in a test, while a folder the user just has no rights to returned
`EACCES` or `EPERM`. Those two must not turn the automatic flow off, because Squirrel.Mac has its own path for asking
for an administrator's password. A path that contains `/AppTranslocation/` also counts as read-only: macOS runs a
downloaded app from such a place until it is moved to Applications.

When the app has a Developer ID signature and only the location is the problem, the "Update available" toast also says
to move Harnu to the Applications folder so it can update itself. The **Download update** button stays. An ad-hoc build
does not get that advice, because moving it would not help.

### Decision 3: when "Update ready" appears

On macOS, show it when **Electron's own `autoUpdater`** emits `update-downloaded`, not when electron-updater does.

electron-updater emits its event as soon as the zip is on disk, before Squirrel.Mac has checked the signature
(`MacUpdater.js`, `dispatchUpdateDownloaded` runs before `nativeUpdater.checkForUpdates`). With that event, a rejected
update would first say "ready", and "Restart now" would then do nothing.

Two more differences from Linux follow from how the library works:

- **Call `checkForUpdates()`, not `checkForUpdatesAndNotify()`.** The second one shows a system notification before the
  signature check. Catch the returned `downloadPromise` too, or a failed download becomes an unhandled rejection.
- **Stop the hourly check once an update is ready.** Each later check would hand the same file to Squirrel.Mac again
  and show another toast. A version released in the meantime is picked up after the restart.

If the person ignores the toast, the update installs when they quit, as on Linux.

### Decision 4: when an update fails

Show one sticky "Update failed" toast that says the update could not be installed and has the existing **Download
update** button, which opens that version's release page. The technical error goes to the log, not the toast.

- **What counts.** A failure after an update was found in the _same_ check. A later hourly check that fails because the
  Mac is offline shows nothing. Today's `updateWasAvailable` never resets, so macOS needs its own per-check state.
- **Once per version per run.** One Squirrel.Mac failure can reach the `error` event twice, and the hourly check
  repeats it.
- **A failure after the restart.** The installer runs after Harnu has quit, so Harnu cannot see it fail. "Restart now"
  therefore saves the target version in `<userData>/update-attempt.json`. At the next start, if Harnu is still older
  than that version, it deletes the file and uses the manual flow for that run, with the "Update failed" toast. The run
  after that tries the automatic flow again. If the version matches or is newer, it only deletes the file.

### Decision 5: "Restart now" asks first

If an agent is working or a file has unsaved changes, "Restart now" shows the same dialog as quitting, before anything
closes. Today it skips that dialog (`bypassQuitConfirm('update-install')`), so it stops agents and drops unsaved edits
without a word.

- It follows the quit rules: the "Confirm before quitting" setting covers working agents, and unsaved files always ask.
- The text says restart, not quit: "Restart anyway", "Restart without saving", "Restarting Harnu now interrupts them."
- **Cancel** changes nothing and keeps the "Update ready" toast. The update still installs at the next quit.
- After a yes, the bypass is set as today, so the dialog does not appear twice.
- This applies to the Linux AppImage too. It is the same button and the same code.

### What stays the same

- **Linux and Windows.** Same checks, downloads and update events, except for Decision 5 on the AppImage. Windows stays
  manual because it is unsigned.
- **Ad-hoc Mac builds**, including `npm run build:mac` without a certificate.
- **0.3.49 and older.** They read only the version from `latest-mac.yml`, so the extra zip does not affect them.

## Slices

One PR. The zip has to be in the release before an automatic build can use it.

### S-1 · Build and check the zip

- acs: AC-1, AC-2, AC-3

- `electron-builder.yml`: add a `zip` target for `x64` and `arm64` **after** the dmg. Keep the default names. They give
  `Harnu-<version>-mac.zip` and `Harnu-<version>-arm64-mac.zip`, and electron-updater picks the file by looking for
  "arm64" in the name.
- `electron-builder.mac-release.yml`: add an `artifactBuildCompleted` hook. For each `.zip` it extracts the app into a
  temporary folder with `ditto -x -k`, runs the existing `verifyMacApp` on it and deletes the folder. It ignores other
  files. In electron-builder 26.18.1 this hook finishes before the upload of that file is scheduled
  (`packager.js`, `emitArtifactBuildCompleted`), so a throw keeps a bad zip off the release.
- `.github/workflows/release.yml`: a manual run also uploads `dist/*.zip` and `dist/latest-mac.yml`.

`latest-mac.yml` is written after every file is built. If one architecture fails, the release has no
`latest-mac.yml`, and installed apps see no update instead of half of one.

### S-2 · Choose the flow and install

- acs: AC-4, AC-5, AC-6, AC-7, AC-8, AC-17, AC-18

- `src/main/updater-policy.ts` (pure): `parseMacSignature(output)`, `isReadOnlyLocation(path, accessErrorCode)`, and
  `usesManualUpdateFlow(platform, mac?)`, where `mac` is `{ developerIdSigned, readOnly }`. On `darwin`, a missing `mac`
  means manual.
- New `src/main/updater-mac.ts`: runs `codesign` and the access check, and returns that object. It never throws.
- `src/main/updater.ts`: on macOS, wait for that result before setting `autoDownload` and `autoInstallOnAppQuit` and
  before the first check. Register `updater:install` right away, as today. Apply Decision 3.
- `updater:manualAvailable` gains an optional `moveToApplications: true`. `App.vue` then uses the longer text.
- `quit-guard.ts` and `quit-confirm.ts`: a function that asks for a restart and returns yes or no, with the restart
  texts in `QuitDialogStrings`. `updater:install` calls it first, installs only on a yes and returns the answer.
- `App.vue`: on a no, the "Update ready" toast stays or comes back.
- New text goes in both `en.json` and `pt-BR.json`.

### S-3 · Failure falls back to the manual download

- acs: AC-9, AC-10, AC-11

- `updater-policy.ts`: a pure function that takes the per-check state and an event, and says whether to show the failure.
- `updater.ts`: `updater:error` gains optional `version` and `releaseUrl`. Only the macOS automatic flow sends them.
- `App.vue`: with a `releaseUrl`, the toast is sticky and has the **Download update** action. Without one it is today's
  8-second toast. New text goes in both `en.json` and `pt-BR.json`.
- The `update-attempt.json` write, read and delete.

### S-4 · Docs

- acs: AC-12

Correct every place that says macOS updates are manual: `README.md`, `CLAUDE.md`, `docs/user/troubleshooting.md`,
`docs/dev/macos-release-signing.md` (also its "Not covered" section, the zip check and the same-team rule), and the
comments in `updater.ts`, `updater-policy.ts`, `App.vue` and `tests/updater-policy.test.ts`. Add to
`docs/user/getting-started.md` that Harnu must be in Applications to update itself, and to `docs/user/sessions.md` that
"Restart now" asks like quitting does. Update the comments in `quit-guard.ts` that say an updater restart is never
confirmed. Add a `CHANGELOG.md` entry that
tells people on older versions they need one more manual download.

### S-5 · Try it with two signed builds

- acs: AC-13, AC-14, AC-15, AC-16

This needs the certificate holder, on their Mac.

1. Build two signed and notarized versions, for example `0.3.90` and `0.3.91`, with a throwaway config that is never
   committed. It points `publish` at a `generic` server on `127.0.0.1`. Check that
   `Contents/Resources/app-update.yml` in the built app has that address. It cannot be edited afterwards, because that
   breaks the signature.
2. Serve the newer build's `latest-mac.yml`, zips and blockmaps from that address.
3. Run a **copy** of the older app, following `docs/dev/live-verify-second-instance.md`. Prefer a separate macOS user
   account: `--user-data-dir` does not move the updater's download cache or Squirrel.Mac's files, which the installed
   Harnu shares.
4. For the failure test, serve a newer version that is signed ad-hoc, so Squirrel.Mac rejects it.
5. Run the x64 build under Rosetta. **It updates to the arm64 build**, because electron-updater prefers arm64 on an
   Apple Silicon Mac. A real Intel Mac gets x64.

Do not add a setting or environment variable that changes the update address in the shipped app. It would let other
software on the Mac choose where updates come from.

### Files may touch

`electron-builder.yml`, `electron-builder.mac-release.yml`, `.github/workflows/release.yml`, `scripts/release/`,
`src/main/updater.ts`, `src/main/updater-policy.ts`, `src/main/updater-mac.ts`, `src/main/quit-guard.ts`, `src/main/quit-confirm.ts`, `src/preload/index.ts`,
`src/renderer/src/App.vue`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `tests/`, and the docs
listed in S-4. No MCP verb changes, so `docs/harnu-features.md` stays as it is.

## Acceptance criteria

| id    | statement                                                                                                                                                                                                    | proof                                                        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| AC-1  | A Mac build makes a dmg and a zip for x64 and arm64. Only the arm64 zip has "arm64" in its name, and `latest-mac.yml` lists both zips                                                                        | test on the config + files of a manual CI run                |
| AC-2  | A zip whose extracted app fails `codesign`, `spctl` or `stapler` stops the build before that zip is uploaded                                                                                                 | test with a fake runner                                      |
| AC-3  | A manual release run that does not publish keeps the zips and `latest-mac.yml` as artifacts                                                                                                                  | `tests/release-workflow.test.ts`                             |
| AC-4  | macOS is automatic only with a Developer ID signature and a writable volume. Ad-hoc, unsigned, unreadable and timed-out results are manual                                                                   | test with captured `codesign` output                         |
| AC-5  | `EROFS` and an `/AppTranslocation/` path are read-only. `EACCES` and `EPERM` are not                                                                                                                         | test                                                         |
| AC-6  | Windows is always manual, and Linux makes the same update checks and sends the same update events as before                                                                                                  | test                                                         |
| AC-7  | On macOS, "Update ready" is sent only after Electron's `autoUpdater` reports the download, and only once                                                                                                     | test with fake updaters                                      |
| AC-8  | After an update is ready on macOS, the hourly check does not run again                                                                                                                                       | test with fake timers                                        |
| AC-9  | A failed download or signature check on macOS shows one "Update failed" toast with **Download update**, which opens that version's release page                                                              | test + seen in the S-5 failure test                          |
| AC-10 | A check that fails before finding an update shows nothing, even if an earlier check in the same run found one                                                                                                | test                                                         |
| AC-11 | If Harnu is still on the old version after "Restart now", the next start uses the manual flow and shows the failure toast. The start after that is automatic again                                           | test                                                         |
| AC-12 | No doc or comment still says macOS updates are manual, except for ad-hoc builds, read-only locations and failures                                                                                            | review + search for `manual` and `unsigned` in the S-4 files |
| AC-13 | On arm64, a signed build finds, downloads and installs a newer signed build, then reopens on the new version                                                                                                 | S-5 run, version before and after                            |
| AC-14 | The x64 build under Rosetta does the same and ends up on the arm64 build                                                                                                                                     | S-5 run, `file` on the app's executable before and after     |
| AC-15 | The updated app passes `codesign --verify --deep --strict`, `spctl` and `stapler validate`, and a terminal starts in it                                                                                      | S-5 run, command output                                      |
| AC-16 | After a rejected update the old version still opens and works. An ad-hoc build and a signed build run from the mounted dmg both show "Update available" instead                                              | S-5 run                                                      |
| AC-17 | "Restart now" with a working agent or an unsaved file asks first, on macOS and the AppImage. Cancel closes nothing and keeps the toast. Yes restarts without asking again. With neither, it restarts at once | test + seen in the S-5 run                                   |
| AC-18 | A signed build on a read-only volume shows "Update available" with the advice to move Harnu to Applications. Ad-hoc and Windows builds show today's text                                                     | test + seen in the S-5 run                                   |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                    | by          |
| ---------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 2026-12-17 | amendment | Approved by the operator in chat. Open questions answered: the release need not wait for this card, "Restart now" asks first, and a signed build on a read-only volume is told to move Harnu to Applications.                                                                                                   | spec author |
| 2026-12-17 | decision  | Tier `standard` maps to the `medium` template. The spec is the card's `spec`, at `docs/specs/<date>-<slug>/spec.md`.                                                                                                                                                                                            | spec author |
| 2026-12-17 | decision  | "Restart now" asks on the Linux AppImage too, and the restart dialog covers unsaved files as quitting does. Both were stated to the operator before approval.                                                                                                                                                   | spec author |
| 2026-12-17 | decision  | Not yet proven: that #646 merges with the file names and hooks it has at `c00eb6bd`; that a `/AppTranslocation/` path is read-only (taken from Squirrel.Mac's message, not reproduced); that Squirrel.Mac installs after Harnu's two-step quit (AC-13 proves it).                                               | spec author |
| 2026-12-17 | decision  | Rosetta is enough for the x64 test; an Intel Mac stays untested unless someone has one. No system notification on macOS when the update is ready, only the toast, as today.                                                                                                                                     | spec author |
| 2026-12-17 | deviation | The event wiring moved out of `updater.ts` into a new electron-free `src/main/updater-flow.ts`, so AC-6 to AC-11 are tested with fake updaters and fake timers. `updater.ts` keeps the I/O: the attempt file, the macOS probe and the IPC handler. Also added: `scripts/release/verify-mac-zip-hook.cjs` (S-1). | implementer |
