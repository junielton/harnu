# D-S-1: page writes are atomic

## CHANGELOG.md

### Fixed

- A project or global memory page is now written whole or not at all: a full disk or a crash in the middle of a write leaves the previous page, not an empty or half one. A page that is a symbolic link stays a link, keeps its permissions, and an empty digest left by an earlier interrupted write no longer counts as that session's digest.

## docs/harnu-features.md

Nothing to say: no verb, answer or affordance changes.

## docs/user/

On the project memory page, one sentence: "Memory pages are saved whole or not at all, so an interrupted write cannot leave a half page. A page you made read-only is left as it is."
