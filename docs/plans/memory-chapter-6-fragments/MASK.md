# MASK — a password typed inside a command

## CHANGELOG.md

### Fixed

- Harnu also hides a password typed inside a command before project memory keeps it, for the tools
  it knows: `zip -P`, `7z -p`, `htpasswd -b` or a password piped into `sudo -S`, for example. It
  cannot know every tool.
- A password written as the default of a variable (`${PW:-…}`), echoed inside `$(…)` or put as one
  word between backticks is hidden too.
- Beside the name of a setting, such as `AUTH_HEADER`, only a short value, an address or plain words
  stay as written.
- Names such as `DB_PW`, `GH_PAT` or `STRIPE_SK` are read as secrets too, and in a connection string
  such as `DATABASE_DSN` only the password is hidden.
- Keys from more vendors are recognised by their shape, among them Twilio, Shopify, DigitalOcean
  and Linear.
- A default password written on the line after the code that reads it is hidden too.
- Fewer harmless lines are hidden: an auth scope or a token lifetime with a plain default, the key
  of a translated label, and `mysql -p$DB_PASS`, which names a variable, stay as written.

## docs/user/project-memory.md

In the same paragraph, replace "API keys (Anthropic, OpenAI, Stripe, Google, AWS)" with:

API keys (Anthropic, OpenAI, Stripe, Google, AWS, Twilio, Shopify, DigitalOcean, Databricks, Linear,
New Relic, Postman and others with a shape of their own)

In **Secrets are replaced, not copied**, after the sentence that ends "`--password`, `sig=` in a
link and \"the password is …\".", add:

Harnu also hides a password typed inside a command: after the flag of a tool that takes one
(`htpasswd -b`, `zip -P`, `7z -p`, `openssl -k`, `ldapsearch -w`, `mongosh -p`,
`smbclient -U user%password`, `net use`, `curl -b`), piped into `sudo -S`, `--password-stdin` or
`--with-token`, written by `npm config set`, `aws configure set` or `git config`, or placed by a
`printf` after a secret's name. These are examples: it knows a list of tools and cannot know every
one, and a sentence that names a tool and its flag may lose the word after it. A variable or a
command in that place (`$PASSWORD`, `$(pass show x)`) says where the password comes from, so it
stays. A password written inside one is hidden: `${PW:-…}`, `$(echo …)`, or one word between
backticks.

`sudo -S` takes the first line of its input as the password, so whatever is piped into it is hidden.
Two things stay: an answer such as `yes`, `n` or a number of up to three digits, and a text with
spaces on its way to `tee`, `cat`, `dd`, `xargs` or a shell that reads it.

A name ending in `_PAT`, `_SK` or `_SIGNING` also names patterns, sort keys and switches, so only a
value of 16 characters or more that looks like a key is hidden there.

Beside the name of a setting, such as `AUTH_HEADER` or `AUTH_URL`, a value shorter than 16
characters, an address with no user in it and plain words stay. Anything else is hidden.

Some ways of passing a password are not recognised, among them `mysqladmin password X`, `smbclient
//host/share X -U name`, `gh secret set NAME -b"X"`, `sudo --user root --stdin`, `$(cat <<< X)`,
`rar`, `openssl passwd` and `curl -U`. A default is also missed when a comment or a blank line
stands between `||` and the value. A default written inside the variable of a setting, as in
`PGPASSWORD=${PW:-X}`, is not hidden.

Replace the sentence "A default written on the same line as such code
(`process.env.API_KEY || \"…\"`) is hidden." with:

A default written beside such code (`process.env.API_KEY || "…"`), on the same line or the next,
is hidden.

## docs/user/agent-control.md

No change.

## docs/harnu-features.md

No change.
