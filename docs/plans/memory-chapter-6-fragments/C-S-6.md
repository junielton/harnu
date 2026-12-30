# C-S-6 — capture only where turned on

## CHANGELOG.md

### Added

- Settings → Memory has a **Capture sessions by default** switch, on as before. Turn it off and
  only the folders where you chose to write session summaries are captured. Turning it off also
  erases the prompts, Claude's replies and command output kept from every other folder; session
  summaries already written stay.

### Changed

- A folder that is not a git repository now covers its subfolders, with the capture switch on or off.
  If you had already stopped session summaries for such a folder, the prompts, Claude's replies and
  command output kept from the subfolders still there are erased shortly after the update, and nothing
  new is captured from them. Session summaries already written stay. A repository inside the folder,
  and a subfolder you switched on yourself, are not touched.

## docs/user/project-memory.md

Under **Turning digests off for a folder**, replace the first sentence ("Every folder writes session
digests unless you say otherwise.") with:

Every folder writes session summaries unless you say otherwise, for one folder here or for all of them
in [Settings → Memory](#capturing-only-where-you-turned-it-on).

In the same paragraph, replace "Outside git each folder has its own switch, and so does a repository
that sits inside another folder: turning that folder off does not turn the repository off." with:

Outside git, a subfolder follows the folder above it too. A repository that sits inside such a folder
has its own switch: turning that folder off does not turn the repository off. Turning a folder off also
erases the prompts, Claude's replies and command output kept from the subfolders that follow it. If you
had turned such a folder off with an earlier version, this happens shortly after the update.

At the end of the same section, add:

### Capturing only where you turned it on

**Settings → Memory → Capture sessions by default** says what a folder you never switched does. It is
on. Turn it off and Harnu captures only the folders where you chose **Write session summaries**, with
what follows them: their subfolders and their worktrees. Every other folder is as described above
for a folder with summaries off, and its menu shows **Off**. A folder you switched keeps your value
whichever way the default goes.

Turning it off also **erases** the prompts, Claude's replies and command output already kept from
every folder that is not on, including text that no longer says which folder it came from. A folder that is on,
by itself or through its main checkout, loses nothing. A command a session ran from inside another
folder that is not on is not kept, even when the session's own folder is on. Session summaries already written stay, as do
`hot.md`, typed pages, decisions and global memory. While it erases, the switch cannot be pressed. If
some text could not be erased, the pane says so and **Erase again** retries; Harnu also tries again
at its next start, and the warning stays until the text is gone.

A worktree whose main checkout cannot be reached follows the repository Harnu recorded for the
session. When nothing says either way (a repository git cannot read, or a command a session ran in
another folder whose git files are broken), Harnu keeps what it has and takes in nothing new, and asks
again the next time it looks.

Turning a folder on, or the default back on, records the moment: a session that has not been active
since then is not captured on its own, by the catch-up or by the fill of a new memory. That includes
a folder you turn on while the erase is still running: only what is active after that moment stays.

An older Harnu running beside this one cannot read the switches while the default is off, so it
writes no summary at all until you turn the default on again.
