# C-S-7 — paths the memory never records

## CHANGELOG.md

### Added

- List paths in `.harnu/capture-ignore`, one glob per line, and project memory leaves them out: a
  command that names one is not recorded, and the path is in no session digest's file list and not
  in `hot.md`. If the file cannot be applied, the digest and `hot.md` say so, with the line. What was
  captured before you added a path stays until **Forget**.

## docs/harnu-features.md

After the paragraph **And what a command printed.**, add:

**A project can leave paths out.** A command that names a path listed in the checkout's
`.harnu/capture-ignore` is not recorded, and that path is in no digest file list and not in
`hot.md`. So a command missing from `commands`, or a file missing from a digest, does not mean it
never ran or never changed. A digest or `hot.md` that says the file cannot be applied means nothing
is recorded until it is mended.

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

A line with no `/` in it names a file or folder at any depth; with a `/` inside it is read from the
top of the checkout. What a folder holds goes with it. `*`, `?`, `[…]`, `**` and `{a,b}` work, lines
starting with `#` are comments, and `!` lines do nothing: the file only takes away. Upper and lower
case are the same where your disk treats them so.

A `/` at the end says the line names a folder. `build/` leaves out `cat build/a.js` and `ls build/`;
the bare word `build`, as in `npm run build`, only when a folder of that name stands there.

**What is left out.** A command that names a listed path is not recorded at all, neither its text nor
its output: written relative or in full, from a subfolder, through any worktree of the repository,
after a prefix (`HEAD:…`, `--file=…`, `@…`), inside quotes, or as Git Bash writes it on Windows. So
is every command run from inside a listed folder. A name is matched whole, so `*.log` does not match
`console.log(x)`, and a web address is not a path. A word that reads like a listed name counts even
when you meant it as text: with the line `data`, `grep -rn data src` is left out. The listed paths
are also left out of the file list of session digests and of the files in `hot.md`.

**Where Harnu cannot tell**, it keeps the command and not its output:

- a program that prints files is handed a variable, or a wildcard that could reach a listed path, or
  runs after a `cd` into a folder held in a variable;
- the output names a listed path, as a search, a diff, a status or a listing does;
- a line of your list has a space or a letter outside English, and the output is from `git` or a
  search whose file names Harnu cannot read in it.

A command too long to check against your list is left out; an output too long to check is not kept.

**What it does not do.**

- It works on paths, not on what is written about them. What you typed, the answers, commit
  subjects, notes, and what a session tells itself after its context is compacted can still name a
  listed path.
- A program that reads a file without naming it, such as a test run, is recorded with what it
  printed, unless that output shows the path. A bare file name in the middle of a sentence is not
  recognised when your line has a wildcard, and neither is a path `git` shortened to `.../`.
- A path reached by another name is not recognised: through a link inside the project, glued to a
  flag of more than one letter (`-xfvault-data/x`), or with its accents stored another way (macOS).
- A path quoted as `$'…'` keeps the command and drops only its output.
- A `#` after a pattern on the same line is part of the pattern, not a comment.
- Inside a nested repository or a submodule, paths are read from its top, and its own list, if it
  has one, is used in place of the project's.
- With a list of hundreds of lines, a command naming many hundreds of files is left out, and such an
  output is not kept, even when none of those files is listed.
- What was captured before you added a line stays until **Forget**.

**When the file cannot be applied**, Harnu records no command and lists no file until you mend it,
and says so where the file list would stand, in the digest and in `hot.md`, with the line number. That
happens when the file cannot be read or keeps changing while it is read, is over 64 KB or 500
patterns, is a link that git tracks or that git cannot be asked about (your own link, to a dotfiles
folder, is followed), or has a line that is no valid glob (an open `[` or `{`, `..`, over 500
characters, or braces that make more than 64 patterns). A session whose commands ran under it is read
once the file is mended; digests and `hot.md` written meanwhile stay without a file list.

## docs/user/agent-control.md

No change.
