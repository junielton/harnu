# C-S-1 — one mask on every copy

## CHANGELOG.md

### Fixed

- Project memory now hides secrets the same way everywhere it copies them: digests, `hot.md`, the
  search of past prompts, the block a new session starts with and what consolidation reads. Before,
  a digest missed shapes the prompt search already hid, such as `DB_PASSWORD=` values.
- More secrets are recognized: Telegram bot tokens, SendGrid, Hugging Face, Stripe webhook and
  Google OAuth keys, Slack and Discord webhook URLs, Azure account keys, `Cookie` headers, netrc,
  Dockerfile and Kubernetes values, SQL and `docker login` passwords, `sig` query values and env
  variables ending in `_KEY`. A `memory_append` that holds one of the new fixed formats is refused.
- A default written on the same line as code that reads a secret, such as `process.env.API_KEY || "…"`, is hidden
  and a `memory_append` that holds one is refused. So are fish `set -x` values, values piped into
  `--password-stdin` and a long one-word quoted password. A quoted passphrase with spaces after a
  password name can still be read as a sentence and stay.
- A `memory_append` with a line that only reads a secret, such as
  `password = process.env.DB_PASSWORD`, is now accepted.
- Lines such as `max_tokens=4096`, `auth.ts:40`, `Tests pass: all green` or
  `auth: add the login screen` stay as written in digests and `hot.md`.
- A long first prompt, shown as a session's title, has its secrets hidden before it is shortened.

## docs/user/project-memory.md

Replace the first paragraph **Secrets are replaced, not copied** with:

**Secrets are replaced, not copied.** Before anything is quoted or shortened, each secret Harnu
recognizes is replaced by a marker such as `[redacted:github-token]` or `[redacted:credential]`. It
is one mask, the same for digests, `hot.md`, the search of past prompts, the block a new session
starts with and what consolidation reads. It knows: API keys (Anthropic, OpenAI, Stripe, Google,
AWS, SendGrid, Hugging Face), GitHub, GitLab, Slack, npm, PyPI and Telegram bot tokens, Slack and
Discord webhook addresses, Azure account keys, JSON web tokens, private key blocks, and values that
only their surroundings give away: `NAME=value` or `name: value` where the name says password,
token or secret (or is an env name ending in `_KEY`), `Authorization`, `x-api-key` and `Cookie`
headers, `.npmrc`, Docker, Dockerfile, Kubernetes and netrc entries, SQL `WITH PASSWORD` and
`IDENTIFIED BY`, a password inside an address, `curl -u`, `mysql -p`, `docker login -p`,
`--password`, `sig=` in a link and "the password is …". Code that reads a secret
(`process.env.API_KEY`), a placeholder or variable (`${API_KEY}`), a count (`max_tokens=4096`), a
line number (`auth.ts:40`) and ordinary sentences (`auth: add the login screen`) stay. So a quoted
passphrase with spaces can stay too. A default written on the same line as such code
(`process.env.API_KEY || "…"`) is hidden. Invisible control characters,
text-direction overrides and zero-width spaces are removed from quoted text. **This is a
best-effort list, not a guarantee**: a secret in a shape Harnu does not know is written as it is, so
keep secrets out of sessions where you can. Pages written before this version are not rewritten. A
note written with `memory_append` that holds a key, token or password of a known fixed shape is
refused, not rewritten.

In **What you asked in past sessions**, replace the sentences from "Secrets are masked before
anything is written" to "so a harmless word after `token:` can be hidden too." with:

Secrets are masked before anything is written, by the same mask the digests use. It errs on the side
of masking, so a harmless word can still be hidden.

## docs/user/agent-control.md

No change.

## docs/harnu-features.md

No change.
