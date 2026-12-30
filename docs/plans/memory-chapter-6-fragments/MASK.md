# MASK — a password typed inside a command

## CHANGELOG.md

### Fixed

- Harnu also hides a password typed inside a command before project memory keeps it: a flag of the
  tool that takes it (`htpasswd -b`, `zip -P`, `7z -p`, `openssl -k`, `ldapsearch -w`,
  `smbclient -U user%password`, `net use`), a value piped into `sudo -S`, `--password-stdin` or
  `--with-token`, a cookie given to `curl -b`, a setting written by `npm config set`,
  `aws configure set` or `git config`, the value a `printf` puts after a secret's name, and names
  such as `DB_PW` or `GH_PAT`. It cannot know every tool.
- A default password written on the line after the code that reads it is hidden too.
- Fewer harmless lines are hidden: an auth scope or a token lifetime with a plain default, the key
  of a translated label, and `mysql -p$DB_PASS`, which names a variable, stay as written.

## docs/user/project-memory.md

In **Secrets are replaced, not copied**, after the sentence that ends "`--password`, `sig=` in a
link and \"the password is …\".", add:

Harnu also hides a password typed inside a command: after the flag of a tool that takes one
(`htpasswd -b`, `zip -P`, `7z -p`, `openssl -k`, `ldapsearch -w`, `mongosh -p`,
`smbclient -U user%password`, `net use`, `curl -b`), piped into `sudo -S`, `--password-stdin` or
`--with-token`, written by `npm config set`, `aws configure set` or `git config`, or placed by a
`printf` after a secret's name. It knows a list of tools and cannot know every one. A variable in
that place (`$PASSWORD`, `$(pass show x)`) is not a password and stays.

Replace the sentence "A default written on the same line as such code
(`process.env.API_KEY || \"…\"`) is hidden." with:

A default written beside such code (`process.env.API_KEY || "…"`), on the same line or the next,
is hidden.

## docs/user/agent-control.md

No change.

## docs/harnu-features.md

No change.
