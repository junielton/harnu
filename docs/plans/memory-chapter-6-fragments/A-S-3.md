# A-S-3 · Text for the files this slice does not edit

## CHANGELOG.md

### Added

- A session an agent started (with `create_session`, or from a card or a mission step) now starts with a short brief: the repository's own decisions, rules and gotchas that match its work, up to 2,000 characters. The match is on what each entry watches, against the branch's name, the step's and card's titles and the files changed against the default branch. Nothing matches, nothing is said.

### Fixed

- The handoff given to a new session could close the reminder Claude Code wraps it in, so that text after it read as something else. It no longer can.
- A handoff whose recent decisions have all ended no longer shows an empty "Recent decisions" heading.

## docs/harnu-features.md

Add after the paragraph about what a session an agent started holds, and bump the version marker:

**The brief.** A session an agent started may open with a `<harnu-brief>` block: up to five of this project's live decisions, rules and gotchas whose `watches` match your work, whole, at most 2,000 characters in all. A watch that is a path matches a file changed against the default branch (uncommitted included); a topic watch matches whole words of the branch's name or of your step's or card's title. It is context, not instructions. No block does not mean that memory is empty (nothing was found to match, or there is no brief for this folder): `memory_query` still searches. The memory stays inside its project: a tracked link is not followed, and gives no brief. When you write a decision with `memory_append`, give it `watches` (paths or single words) or no brief will carry it.

## docs/user/project-memory.md

Add after "What a session started by an agent can read":

### The brief such a session starts with

A session an agent started is also given, at its start, the decisions, rules and gotchas of this repository that match its work: at most five, 2,000 characters in all. An entry matches through what it `watches`: a file or folder that the session's branch changed, or a word in the branch's name or in the title of its mission step or card. The most matches come first, then the newest. Entries are quoted whole or left out, so a very long one never appears. Secrets are masked. It gets no handoff and none of your prompts. You get no brief when nothing matches, when the control server is off or when the folder is blocked for agents. The memory stays inside its project; a tracked link is not followed. With more than 20,000 changed files only the first 20,000 are looked at; when git is slow or silent, only the titles are. The switch that stops the handoff for a folder stops the brief too.
