# C-S-7 — paths the memory never records

## CHANGELOG.md

### Added

- List paths in `.harnu/capture-ignore`, one glob per line, and project memory leaves them out: a
  command that names one as a path is not recorded, and the path is in no file list of a session
  digest or of `hot.md`. What was captured before you added a path stays until **Forget**.

## docs/harnu-features.md

After the paragraph **And what a command printed.**, add:

**A project can leave paths out.** A command that names a path listed in the checkout's
`.harnu/capture-ignore` is not recorded, or, where Harnu cannot tell, is recorded without its
output; the path is in no digest file list and not in `hot.md`. So a missing command, output or
file does not mean it never ran or changed. A digest or `hot.md` saying the file cannot be applied
means nothing is recorded until it is mended.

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

**What is left out.** A command that names a listed path is not recorded, neither its text nor its
output: written relative or in full, from a subfolder or a worktree, after a prefix (`HEAD:…`,
`--file=…`, `@…`), quoted as a path, or as Git Bash writes it on Windows. So is every command run
from inside a listed folder, and a quoted text naming one that goes to a shell (`bash -c`, `… | sh`)
or begins with a program that prints files (`bash <<< "cat vault-data/x"`). A name is matched whole,
so `*.log` does not match `console.log(x)`, and a web address is not a path. A word that reads like
a listed name counts even when you meant it as text: with the line `data`, `grep -rn data src` is
left out. The listed paths are also left out of the file list of session digests and of `hot.md`.

**Where Harnu cannot tell**, it keeps the command and not its output:

- a listed name stands in any other quoted text with blanks, as in a commit message or `psql -c`;
- a program that prints files (`git show` and `git blame` included) is handed a variable, names by
  `xargs`, or a wildcard that could reach a listed path, or runs after a `cd` into a variable;
- a search over folders, or a diff (`git diff`, `show`, `log -p`, `gh pr diff`), can print text
  without saying whose: a search told to leave file names out or to print them another way
  (`grep -rh`, `rg -I`, `rg --heading`, `--json`, `-z`), over any folder; and either of the two piped
  into anything but `head`, `tail`, `sort`, `uniq`, `wc`, `less`, `cat` or `tee`, since a `grep`,
  `cut`, `sed` or `awk` after it can take the names away. A diff loses its output through `tail` too,
  which can cut its header off. This holds as soon as your project has a list, whatever it lists;
- the output names a listed path, as a search, a diff, a status or a listing does;
- a line of your list has a wildcard and a space or a letter outside English, and `git`, a search or
  a listing printed a line Harnu cannot read a name in.

In an output, a line of your list without a wildcard, with a `/`, a dot or a space inside, is looked
for anywhere, even in a sentence. A single word (`data`, `secrets/`) and a line with a wildcard count
only where a path stands: beside a `/`, in a diff header, before `:12:`, in `git status`, or alone on
a line of a listing. So `data` in the name of a test or in a commit subject drops nothing. A command
too long to check against your list is left out; an output too long to check is not kept.

**What it does not do.**

- It works on paths, not on what is written about them. What you typed, the answers, commit
  subjects, notes, and what a session tells itself after its context is compacted can still name a
  listed path.
- Harnu knows `grep`, `rg`, `git grep` and git's diffs. Text that another tool printed from a file
  (`tar -xO`, a test run), or that was filtered in another way (through a file, or `<(…)`), can be
  kept. So the list is not a safe: a secret belongs outside the project.
- A listed path reached by another name is not recognised, so its text can be kept: a link inside the
  project, a flag glued to the path (`-xfvault-data/x`), the path as WSL writes it (`/mnt/c/…`), or
  with its accents stored another way (macOS).
- A path `git` shortened to `.../` is not recognised.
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
