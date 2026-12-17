# Signing and notarizing the macOS release

From the release after 0.3.49, the macOS build is signed with a Developer ID Application certificate, notarized by Apple and stapled, for both x64 and arm64. Releases up to and including 0.3.49 are not. Windows stays unsigned and Linux has no signing step.

This page is for the people who maintain the release. It covers the setup, a test run from a branch, what each failure looks like, and how to rotate the credentials.

## How it fits together

| Piece                                     | What it does                                                                                                                                                                                                          |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `electron-builder.yml`                    | The default config. It keeps an ad-hoc signature and no notarization, so a contributor with no certificate can still run `npm run build:mac`. Release CI does not use it alone.                                       |
| `electron-builder.mac-release.yml`        | Extends the default. Turns on `notarize` and `forceCodeSigning`, leaves `mac.identity` empty so the identity comes from the imported certificate, and sets the `afterSign` check. It holds no name, email or team id. |
| `.github/workflows/release.yml`           | Job `release` builds Linux and Windows, as before. Job `release-mac` builds, signs, notarizes and checks macOS, and is the only job that references the `macos-signing` environment.                                  |
| `scripts/release/check-mac-secrets.mjs`   | First step of `release-mac`. Fails, before anything is installed or built, and names every secret that is missing. No ad-hoc fallback.                                                                                |
| `scripts/release/write-apple-api-key.mjs` | Writes the `.p8` to `$RUNNER_TEMP` with owner-only permissions. The same script with `--remove` deletes it in an `always()` step.                                                                                     |
| `scripts/release/verify-mac-app-hook.cjs` | The `afterSign` hook. Checks each app: strict `codesign` verification, a Developer ID Application authority with the hardened runtime, `spctl` reporting "Notarized Developer ID", and `stapler validate`.            |
| `scripts/release/verify-mac-zip-hook.cjs` | The `artifactBuildCompleted` hook. Extracts each finished `.zip` with `ditto -x -k` into a temporary folder and runs the same four checks on the app inside, then deletes the folder. Other files are ignored.        |

### Why the check runs where it does

The hook runs after notarization and before the installer exists. In electron-builder 26.18.1 (`app-builder-lib/out`):

1. `platformPackager.js` `doPack` calls `doSignAfterPack`, which calls `signApp`, which reaches `MacPackager.sign` in `macPackager.js`.
2. `sign` runs `doSign` (codesign), then `notarizeIfProvided` (`mac/MacTargetHelper.js`), which calls `@electron/notarize`. That submits the app and then staples the ticket (`stapleApp`).
3. Back in `doSignAfterPack`, `emitAfterSign` fires the `afterSign` hook. This is our check.
4. Only then does `macPackager.js` `packMacTargets` call `packageInDistributableFormat`, which builds the dmg. The upload happens after the dmg exists.

A hook that throws aborts the build for that app, so its dmg is never built or uploaded. The hook runs once per architecture.

Two limits to know:

- x64 and arm64 are packed one after the other, and a finished dmg is uploaded while the next architecture is still being signed. If the arm64 check fails after the x64 dmg went up, the release holds the x64 installer and not the arm64 one. Each uploaded app has passed its own check, but the release can be half there. Delete the incomplete assets and re-run.
- `release-mac` is a separate job from `release`, with `fail-fast` off for the other two. A failure in the macOS job does not stop Linux and Windows from publishing, so a release can also be missing its macOS installers.

### The zip the updater installs from

The build also makes a zip per architecture (`Harnu-<version>-mac.zip` and `Harnu-<version>-arm64-mac.zip`) and a `latest-mac.yml` that lists both. An installed Harnu updates from these, not from the dmg: electron-updater fails with `ERR_UPDATER_ZIP_FILE_NOT_FOUND` without a zip, and picks the Apple Silicon file by finding "arm64" in its name, so keep the default artifact names. An Apple Silicon Mac running the Intel build gets the arm64 one.

The zip is made from the app the `afterSign` check passed, but what users end up running is what comes out of it, so `verify-mac-zip-hook.cjs` checks that too. In electron-builder 26.18.1, `packager.js` `emitArtifactBuildCompleted` awaits this hook before it emits `artifactCreated`, which is what schedules the upload, so a zip that fails is never uploaded. `latest-mac.yml` is written only after every file is built: if one architecture fails, the release has no `latest-mac.yml`, and installed apps see no update rather than half of one.

### Which builds can update themselves

At startup a packaged Harnu runs `codesign -dv` on itself (`src/main/updater-mac.ts`). It uses the automatic flow only with a Developer ID Application signature and a team, and only when the folder holding the app is not on a read-only volume (`EROFS`) or in App Translocation. Squirrel.Mac, which installs the update, accepts it only if it satisfies the running app's designated requirement: for a Developer ID build that is the app's identifier plus the certificate's team. Two consequences:

- **A release signed by a different Apple team cannot update existing installs.** Everyone would need one manual download. Renewing the certificate within the same team is fine.
- An ad-hoc build (`npm run build:mac`, 0.3.49 and older) pins its own hash, so no newer build ever satisfies it. Those keep the manual "Download update" flow.

## The five secrets

They live in a GitHub **environment** named `macos-signing`, not in the repository secrets. Only the `release-mac` job references it. The Linux and Windows job never does, and gets no Apple value at all.

| Secret                 | What it holds                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| `MAC_CSC_LINK`         | The Developer ID Application certificate with its private key, exported as a `.p12`, as base64.                 |
| `MAC_CSC_KEY_PASSWORD` | The password you gave the `.p12` when you exported it.                                                          |
| `APPLE_API_KEY_P8`     | The **content** of the App Store Connect API key file (`AuthKey_XXXX.p8`), not its path. It must be a Team key. |
| `APPLE_API_KEY_ID`     | The key's id, shown next to it in App Store Connect.                                                            |
| `APPLE_API_ISSUER`     | The issuer id shown at the top of the App Store Connect keys page.                                              |

Inside the job, each secret reaches only the step that needs it, as an environment variable. None is put in a command argument, echoed, or uploaded as an artifact. The `.p8` is written to a file because electron-builder reads `APPLE_API_KEY` as a path, never as content. It lives under `RUNNER_TEMP` (never in the checkout), is owner-only, and is removed by an `always()` step even when the build fails.

The workflow maps `MAC_CSC_LINK` and `MAC_CSC_KEY_PASSWORD` to electron-builder's `CSC_LINK` and `CSC_KEY_PASSWORD` only in the macOS build step. Windows signing also falls back to `CSC_LINK`, which is why the Apple values must never reach the Windows job.

### Set up the environment (repository owner, before the PR merges)

A workflow that references an environment that does not exist makes GitHub create it **with no protection at all**. So the repository owner creates and protects `macos-signing` first, and only then adds the secrets and merges the workflow change.

1. Repository **Settings → Environments → New environment**, name `macos-signing`.
2. **Deployment branches and tags**: choose "Selected branches and tags" and add a tag rule `v*`. Nothing else is allowed.
3. **Required reviewers**: add the owner (and anyone else who may approve a release). The macOS job then waits for one approval per run and receives no secret before it. This is available on public repositories.

The tag rule alone is not enough: anyone with write access can push a `v*` tag onto a commit that changes the workflow. The required reviewer is what puts a person between that push and the secrets. Read the workflow run's changes before you approve it.

Per GitHub's documentation, only the repository owner can create or configure an environment in a personal-account repository, while any collaborator can set its secrets through the API. So the person who holds the certificate can set the five secrets without handing the key to anyone.

### Set the secrets

Each command reads from a file, a pipe or a prompt. Never put a value in the command line: it ends up in your shell history and in the process list.

```bash
# The certificate: base64 of the .p12, piped in.
base64 -i DeveloperID.p12 | tr -d '\n' | gh secret set MAC_CSC_LINK --env macos-signing --repo junielton/harnu

# The key file, read from the file itself.
gh secret set APPLE_API_KEY_P8 --env macos-signing --repo junielton/harnu < AuthKey_XXXXXXXXXX.p8

# These three prompt for the value (the input is hidden).
gh secret set MAC_CSC_KEY_PASSWORD --env macos-signing --repo junielton/harnu
gh secret set APPLE_API_KEY_ID --env macos-signing --repo junielton/harnu
gh secret set APPLE_API_ISSUER --env macos-signing --repo junielton/harnu
```

On Linux, use `base64 -w0 DeveloperID.p12` instead of `base64 -i`. Export the `.p12` from Keychain Access with the certificate and its private key selected together, and keep one encrypted backup of it (in a password manager, say) and delete every other copy once the secret is set. GitHub secrets cannot be read back, so without that backup a lost secret means exporting or issuing a new certificate.

### The risk, plainly

Repository secrets can be used by anyone with write access to the repository: a workflow on a branch they push can read them. An environment limited to `v*` tags and set up by the repository owner is the stronger option, and it is the one this setup uses. Its protection is only as good as its rules, so review who has write access, keep the required reviewer, and read what you approve. If the certificate or the key is ever exposed, treat it as compromised and rotate it (below).

## Test a run from a branch, before tagging

A manual run builds, signs, notarizes and checks everything without touching a release.

1. The `macos-signing` environment only accepts `v*` tags, so a branch cannot use it yet. As the repository owner, **temporarily** add the branch under the environment's deployment branches and tags.
2. **Actions → Release → Run workflow**, pick the branch, leave **Publish to the GitHub release** unticked.
3. Approve the macOS job when the required reviewer asks. Read the run first.
4. When the run ends, the installers are workflow artifacts (`installers-macos`, `installers-ubuntu-latest`, `installers-windows-latest`), kept for 3 days. No release is created or changed, on any OS: with `publish` off the build step runs `--publish never` and does not receive the GitHub token.
5. **Remove the branch from the environment's rules again.**
6. To check an installer by hand, mount the dmg, copy the app out and run:

```bash
codesign --verify --deep --strict --verbose=2 Harnu.app
spctl --assess --type execute --verbose=4 Harnu.app   # source=Notarized Developer ID
xcrun stapler validate Harnu.app
```

A `v*` tag push always publishes, as before. Ticking `publish` on a manual run publishes from whichever ref you picked, so only do that from a tag.

## What each failure looks like

These are the shapes to look for, taken from the scripts and from electron-builder's source. A real run is what confirms the exact wording.

| What you see                                                                                        | What it means                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The macOS job does not start, or says the branch or tag is not allowed to deploy to `macos-signing` | The ref is not allowed by the environment's rules. Add the tag or branch (see the test run above).                                                                                                 |
| The macOS job waits for a long time                                                                 | It is waiting for the required reviewer.                                                                                                                                                           |
| Step **Check Apple signing secrets** fails: `Missing macOS signing secrets: …`                      | The named secrets are not set in the `macos-signing` environment. Only names are printed.                                                                                                          |
| The same step says `APPLE_API_KEY_P8 looks wrong`                                                   | The secret holds a path or a key id, not the content of the `.p8`.                                                                                                                                 |
| **Build, sign and notarize** fails with a `security import` error                                   | The `.p12` password is wrong, or `MAC_CSC_LINK` is not valid base64 of the `.p12`.                                                                                                                 |
| electron-builder reports `skipped macOS application code signing`                                   | No usable Developer ID Application identity in the certificate. Re-export it with its private key.                                                                                                 |
| A `notarytool` error such as 401, or `Invalid`                                                      | The API key, key id or issuer id is wrong, or the key is not a Team key. For `Invalid`, read the log `notarytool` prints.                                                                          |
| A notarization error that mentions a required agreement                                             | Apple has a new agreement waiting in the developer account. Accept it in the account, then re-run.                                                                                                 |
| `The signed app failed its release checks, so nothing is uploaded:` followed by a list              | The `afterSign` check found a problem, such as a missing hardened runtime, an ad-hoc signature, a spctl source that is not "Notarized Developer ID", or an unstapled ticket. The list names which. |
| Linux or Windows assets are on the release and macOS ones are not (or only one macOS architecture)  | A macOS check or step failed after the other job published. Fix it, delete the incomplete assets, and re-run.                                                                                      |

The build log prints the certificate's name (electron-builder logs the identity it signs with). That name is also in the signature of every shipped app, so it is not a secret. The scripts never print a secret value.

## Rotate

- **The certificate.** Create a new Developer ID Application certificate in the Apple developer account, export it with its private key as a `.p12`, and set `MAC_CSC_LINK` and `MAC_CSC_KEY_PASSWORD` again. Do a test run, then revoke the old one.
- **The API key.** Create a new Team key in App Store Connect, set `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID` and (if it changed) `APPLE_API_ISSUER`, do a test run, then revoke the old key.
- **After any exposure**, rotate first and investigate second.

The current certificate expires in **January 2028**. Put a reminder in your calendar for the autumn before. After it expires, the signing step fails and no new macOS release can be made until the certificate is replaced. Apps that were already released are signed with a secure timestamp, which is what notarization requires, so they are not affected.

## Not covered

- A signed update run end to end. Testing one needs two signed builds and a local update feed: build two versions with a throwaway config whose `publish` is a `generic` server on `127.0.0.1` (never committed, and never a setting in the shipped app), serve the newer one's `latest-mac.yml`, zips and blockmaps, and run a copy of the older app, preferably in a separate macOS user account (`--user-data-dir` does not move the updater's cache or Squirrel.Mac's files). See `docs/specs/2026-12-17-mac-auto-update/spec.md`, S-5.
- Windows signing, and any change to the entitlements in `build/entitlements.mac.plist`. A signed arm64 build was launched with them under the hardened runtime. x64 was not tested before the first CI run.
