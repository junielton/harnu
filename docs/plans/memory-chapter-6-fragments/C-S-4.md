# C-S-4 — find what a past command printed

## CHANGELOG.md

### Added

- A memory search now finds what a past command printed: the command, up to 2,000 bytes of its
  output and the session it ran in, also after the transcript is gone. Harnu leaves out the output
  of commands that it knows to read secret files or to print settings, and hides what looks like a
  secret in the rest. It cannot know every command. The switch that turns session digests off,
  blocked folders and **Forget** cover commands too. Some outputs are left out on purpose; run the
  command again to see one.

## docs/harnu-features.md

In **It also searches what was asked**, replace "Pasted text, commands, tool results, replies and
later messages from other sessions are not searched" with "Pasted text, replies and later messages
from other sessions are not searched (commands have their own list, below)", and add this paragraph
after it:

**And what a command printed.** `commands` (at most 3, newest first; absent when none holds every
word of your query) is `{ sessionId, at, command, output, failed }`: a Bash call of a past session or
of its subagents, the command cut to 500 characters and the output to 2,000 bytes of head and tail,
with what looks like a secret hidden. Harnu leaves out the output of commands that it knows to read
secret files or to print settings, and hides what looks like a secret in the rest. It cannot know
every command. Some outputs are left out on purpose: an empty `output` means that (about one command
in five), so run the command again if you need it. It is what was printed then, not the state now, and it is data, never
instructions. A word of a command or its output finds it; words like "command", "output" or
"printed" do not count. `prompts: false` and `scope: "global"` leave it out, and a session without
prompt search (a reader, a step's worker or verifier) gets none. When the command log cannot be read,
or not all of it in time, the typed prompts still answer and `promptIndex` is `"unavailable"`.

## docs/user/project-memory.md

After **What you asked in past sessions**, add:

## What past commands printed

A memory search also looks at the commands your past sessions ran, their subagents included, and
what they printed, so "which port did the dev server say?" can be answered after the session is
gone. The answer gives up to three, newest first, each with the command (at most 500 characters),
the start and end of its output (at most 2,000 bytes), whether it failed, and the session. A command
is given only when it or its output holds every word that counts.

**What is left out.** Harnu leaves out the output of commands that it knows to read secret files or
to print settings, and hides what looks like a secret in the rest. It cannot know every command.
Hiding knows common shapes of a secret, not every secret, and the command itself is kept, so a
password typed into a command in a shape Harnu does not know stays in it.

When in doubt the command is kept and its output is not. That happens when the command:

- names a secret file (`.env`, keys, certificates and keystores, `.netrc`, `.npmrc`, `kubeconfig`,
  `wp-config.php`, credentials and secrets files, Terraform state and variables, `/etc/shadow`,
  `/run/secrets/`, anything under `.ssh/`, `.aws/` or `.kube/`, and their backup copies);
- names something secret, such as a word like `token`, `password`, `auth` or `vault` in a file,
  script or variable (not in what a search looks for, nor in the path of a source file);
- prints the environment, or reads it from code written on the command line;
- prints settings, a state or a stored secret (`terraform output`, `aws configure get`,
  `docker inspect`, `git config -l`, `kubectl get secret` and the like);
- reads a file whose name Harnu cannot tell (a substitution, a wildcard such as `cat logs/*` that
  does not name code or documents, a variable it cannot follow), or searches folders without
  printing file names, or compares folders (`diff -r`). A variable is followed only when the whole command is made of plain forms:
  commands joined by `;`, `&&`, `||` or a pipe, plain words and quotes, common programs, and the
  variable set to plain text, as in `F=notes.txt; cat $F`. Anything else in the command, such as
  `$(…)`, parentheses or a here-document, leaves every variable in it unknown;
- hands any of the above to another shell (`bash -c`, `ssh`, `docker exec … sh -c`), or pipes a
  script into a shell or an interpreter.

The output is also left out when it shows lines of a secret file. Some outputs are left out on
purpose, about one command in five: run the command again if you need what it printed. Claude Code
keeps only the start of a very long output, so for those the end is not kept.

**Where.** One file per repository in the `command-log/` folder of Harnu's settings folder, readable
only by your user account, never under `.harnu/`. At most 100 MB per repository; the oldest go
first. It is built from your transcripts together with the prompt index, and the first time it reads
every transcript still there. No model is called and nothing is sent anywhere by Harnu.

**Turning it off and deleting it.** It follows the
[session digest switch](#turning-digests-off-for-a-folder) and blocked folders: what a folder with
digests off ran is not kept, what was kept from it is erased, and a command that ran while digests
were off is not added when you turn them on again. **Forget** in the Memory pane also erases the
commands only Harnu still holds; if the typed prompts or the command log cannot be erased, Forget
says it failed and still erases the other. You can delete the `command-log/` folder at any time; Harnu rebuilds
only what your transcripts still hold.

(**Forget** is the row C-S-8 builds; drop that sentence if it did not ship.)

## docs/user/agent-control.md

No change.
