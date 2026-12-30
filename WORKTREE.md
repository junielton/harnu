---
dir: .claude/worktrees/{slug}
from: main
setup:
  - if [ -f scripts/dev/worktree-install.mjs ]; then node scripts/dev/worktree-install.mjs; else npm ci; fi
boot:
  model: sonnet
---

# Worktree setup — Harnu

The setup installs the dependencies, one of two ways, with the same result:

1. **`npm ci`**, the first time a given `package-lock.json` is installed. It installs the deps
   (npm is the only package manager here, don't use yarn/pnpm/bun, there's no lockfile
   for them) and triggers the `postinstall` script (`electron-builder install-app-deps`), which
   rebuilds `node-pty`, the only native module in this repo, against Electron's
   V8 ABI. With a warm npm/electron-builder cache this adds only a few seconds;
   on a cold cache (first install ever on a machine, or CI) it compiles from
   source and can take a couple of minutes. Either way it is **not optional**:
   skip it and the PTY backend fails to load at runtime. A pristine copy of the result is
   then kept in `.git/harnu-node-modules/`.
2. **A copy-on-write clone of that copy**, for every later worktree with the same lockfile,
   install config, platform and Node version (`scripts/dev/worktree-install.mjs`). It takes
   about two seconds. The clone is checked against the lockfile and opens a pty before it
   becomes `node_modules`, and any doubt runs `npm ci` instead.

A cloned `node_modules` is the worktree's own: editing it, or running `npm install`, never
reaches another worktree. To force a real install, run `npm ci`. `.git/harnu-node-modules/`
is safe to delete at any time; the script keeps at most three copies there. Cloning needs APFS
(macOS) or a filesystem with reflinks (Btrfs, XFS); elsewhere every worktree runs `npm ci`. The
`if` in the setup line is for branches older than the script.

Notes for the session working in this worktree:

- No `.env` is required for the normal dev flow — Harnu is an Electron desktop app
  with no server-side secrets to seed. If a future branch introduces one, add
  `seed.copy: [.env]` here.
- Node **>= 22** is required (`.nvmrc` pins `22`). If `npm ci` fails with an
  engine/native-module error, check `node --version` first — a stale Node in PATH
  (nvm/mise shim ordering) is the usual cause, not a real repo problem.
- Canonical smoke check after setup: `npm run typecheck` (runs `typecheck:node`
  then `typecheck:web`) — fast enough to be the go/no-go signal that the worktree
  is usable. `npm run build` also works but is slower (typecheck + electron-vite
  build) and only needed before packaging.
- If you upgrade the `electron` dependency on this branch, run `npm install` so
  `electron-builder install-app-deps` rebuilds `node-pty` again for the new ABI.
- Linux/KDE + Wayland: `npm run dev` can be flaky under webkit2gtk. If you hit
  freezes/scroll glitches while live-verifying, retry with
  `GDK_BACKEND=x11 npm run dev`.
