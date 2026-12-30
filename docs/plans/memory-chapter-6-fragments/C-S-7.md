# C-S-7 — paths the memory never records

## CHANGELOG.md

### Added

- List paths in `.harnu/capture-ignore`, one glob per line, and project memory leaves them out: a
  command that names one is not recorded, and the path is in no session digest's file list and not
  in `hot.md`. What was captured before you added a path stays until **Forget**.

## docs/harnu-features.md

After the paragraph **And what a command printed.**, add:

**A project can leave paths out.** A command that names a path listed in the checkout's
`.harnu/capture-ignore` is never recorded, and that path is in no digest file list and not in
`hot.md`. So a command missing from `commands`, or a file missing from a digest, does not mean it
never ran or never changed.

## docs/user/project-memory.md

After **What past commands printed**, add:

## Paths the memory never records

Write the paths you want left out in `.harnu/capture-ignore`, at the top of the checkout, one per
line. A worktree without the file reads the one of the main checkout.

```
# data that stays out of the memory
vault-data/
*.ledger
config/prod/**/*.yml
```

A line with no `/` in it names a file or folder at any depth; with a `/` it is read from the top of
the checkout. What a folder holds goes with it. `*`, `?`, `[…]`, `**` and `{a,b}` work, lines
starting with `#` are comments, and `!` lines do nothing: the file only takes away. Upper and lower
case are the same where your disk treats them so. A trailing `/` changes nothing, so `build/` also
leaves out a command that only has the word `build`, such as `npm run build`.

**What is left out.** A command that names a listed path is not recorded at all, neither its text nor
its output, however the path is written: from a subfolder, in full, through a worktree or inside
quotes. The listed paths are also left out of the file list of session digests and of the files in
`hot.md`.

**Where Harnu cannot tell**, it keeps the command and not its output: a program that prints files is
handed a variable, or a wildcard that could reach a listed path, or runs after a `cd` into a folder
held in a variable. This happens to about one command in a hundred.

**What it does not do.** It works on paths, not on what is written about them: what you typed, the
answers, commit subjects and notes can still name a listed path. A program that reads a file without
naming it on the command line, such as a test run, is recorded with what it printed, unless that
output shows the path. What was captured before you added a line stays until **Forget**.

**When the file cannot be applied**, Harnu records no command and lists no file until you fix it:
the file cannot be read, is over 64 KB or 500 patterns, is a link that leads out of the repository,
or has a line that is no valid glob (an open `[` or `{`, `..`, over 500 characters, or braces that
make more than 64 patterns). The commands from that time are read once the file is fixed; digests and
`hot.md` written meanwhile stay without a file list.

## docs/user/agent-control.md

No change.
