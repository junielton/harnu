# T545 T122: what Harnu adds to each Codex request, and how to make it small

2027-01-01 · Codex CLI 0.180.0 · `integration/T545-track-f` at `5ab7d33df` · guide `harnu-features v217` · a study, no product code

**Harnu adds about 43,500 tokens to every Codex request, and nearly all of it is the guide.** The tool definitions are
not in the request: Codex loads them on demand. **Recommended: a short guide per kind of session, with the rest in topics
that Codex reads when it needs them. Tried: 1,400 to 1,900 tokens for your sessions, 450 to 1,250 for an agent's. Nothing
becomes unreachable. Target: at most 2,000 tokens for your sessions and 1,500 for an agent's.**

## 1. Sizes today

Characters are those of the JSON Codex sent to a fake model. Tokens are counted with OpenAI's public tokenizer
`o200k_base`; which one these models use is not published, so they are an estimate (3.9 characters a token for the guide).

| First request, tokens           | gpt-6.1-sol          | gpt-5.5              | A model Codex does not know |
| ------------------------------- | -------------------- | -------------------- | --------------------------- |
| Codex alone                     | 11,161 (52,677 ch.)  | 7,742 (37,266 ch.)   | 46,048 ch.                  |
| A session you start             | 54,670 (224,456 ch.) | 51,682 (210,919 ch.) | 391,621 ch.                 |
| One an agent starts             | 54,589               | 51,601               | not run                     |
| One for a mission step          | 54,711               | 51,723               | not run                     |
| **Harnu's part, yours**         | **43,509**           | **43,940**           | **345,573 ch.**             |
| of it: guide and two lines      | 169,500 ch.          | 169,500 ch.          | 169,500 ch.                 |
| of it: Harnu's tool definitions | one line, 100 ch.    | one line, 100 ch.    | 172,000 ch.                 |

- **The card's 81,000 tokens counted the tools too.** Our fake model's catalog entry has tool search off. All 15 entries of
  Codex 0.180.0's own catalog have it on. Only a model Codex does not know (a local one, say) gets all 88 definitions.
- A session promoted to orchestrator also gets that role's text, 8,200 characters. This study leaves it alone.
- **An agent's session gets the whole guide and one verb** (`message_read`), or six for a mission step.
- **Claude Code 2.1.358**, same measurement with a made-up key: 50,621 characters alone, 242,331 with Harnu (about 48,000
  tokens more at 4 characters a token). The guide is in its system prompt, ten verbs are defined, 78 are only names.

## 2. When the guide is sent

It is one message in the history, so it is in **every** request, once. Still once after a compaction, a resume and a fork.
Each subagent gets it too. After `/new` in the terminal it is gone, with Harnu's tools, as today. A resume with another
text does not replace the one a conversation has: old conversations keep the long guide until they compact.

## 3. Tools on demand

It works with nothing to switch on. How depends on the model: gpt-5.5 has a `tool_search` tool, which found the
right verb in 6 of 6 searches (each answer 9,700 to 26,900 characters, and it stays in the history). The other 14 run code
and look in a list, `ALL_TOOLS`: 2,600 characters for all names, 5,500 for one verb. Both call a verb without searching if
they know its name. Of the settings for a server, `enabled_tools` is accepted in the thread's `config` but would take verbs
away, and `omit_tools_from` makes it worse (all 172,000 characters come back).

## 4. Reading the rest when needed

Tried with a 20,000-character text, in Ask and in Read only, on both models. Nobody was asked.

| Way                                    | Result                                                                                  |
| -------------------------------------- | --------------------------------------------------------------------------------------- |
| **MCP resource** (`read_mcp_resource`) | Works, also where the user's permission profile hides files. Needs no file and no verb. |
| File, read with `cat`                  | Works, but not under such a profile.                                                    |
| MCP tool marked `readOnlyHint`         | Works. Without the mark Codex asks first, and no verb of Harnu has it.                  |
| Codex skill from a folder Harnu names  | Is listed in Ask and Read only, by name and path only. It is a file, so the same limit. |

Codex cuts an answer at about 40,000 characters, in the middle. So the guide has to be in topics, each below 32,000.

## 5. Caching and cost

The start of the request never changes: the next one begins with the whole earlier one, same tools, same cache key. So a
real account should pay the full price once and the cached price after that. By OpenAI's pages on 2027-01-01, for gpt-6.1-sol
([prices](https://developers.openai.com/api/docs/models/gpt-6.1-sol), [plans](https://developers.openai.com/codex/pricing),
[caching](https://developers.openai.com/api/docs/guides/prompt-caching)):

|                                   | Guide today, plan | Guide today, API key | Short guide, plan |
| --------------------------------- | ----------------- | -------------------- | ----------------- |
| First request, or after the cache | 2.2 credits       | $0.11                | 0.07 credits      |
| Each later one                    | 0.11 credits      | $0.0044              | 0.004 credits     |

Caching does not free the room: the guide fills 16% of a 272,000-token window (9% of gpt-6.1-sol's 500,000), so a
conversation compacts sooner. **Not knowable without an account:** how often the cache really hits (it lasts at least 30
minutes), whether a subagent shares it, and how a plan's limits count cached tokens.

## 6. What in the guide is wrong or useless for Codex now

- **Not for Codex at all, 9,900 characters:** pasted images, links shelf, `SendMessage`, `peer`, bundled skills,
  `doc-reader`. Since F6 to F11 these left the card's list, because they work: messages, mission steps, the orchestrator.
- **Wrong for Codex where they stand:** "pass your own `sessionId`" (Harnu fills it in), "the core verbs are there from the
  first turn", "no permission prompt per verb", read-only automations (Codex is refused).
- **For an agent's session, nearly everything:** what it can use fits in 1,300 to 2,200 characters.
- **Wrong for every client:** "Resources: `harnu://fleet` …". The server registers no resource.

The rest is right but rarely needed at once: browser 20,400 characters, automations 16,900, missions 16,600, containers and
cleanup 16,000, terminals 11,200, canvas 11,200, walks 11,100.

## 7. The ways

| Tokens Harnu adds     | A. Cut what is wrong     | B. Short guide and topics      | C. Middle guide and topics    |
| --------------------- | ------------------------ | ------------------------------ | ----------------------------- |
| A session you start   | about 40,000 (estimated) | **1,436 / 1,867 (tried)**      | about 13,000 (estimated)      |
| An agent's / a step's | 446 to 1,236 (tried)     | **446 to 1,236 (tried)**       | 446 to 1,236 (tried)          |
| Reading one topic     | –                        | 600 to 6,500, once             | the same, less often          |
| What is lost          | nothing                  | nothing; most is read later    | nothing; less is read later   |
| Work                  | small: a text per kind   | medium: also topics, resources | medium, and two texts to tune |
| Risk                  | stays 20 times too big   | a model acts before it reads   | grows back most easily        |

Ranges are gpt-6.1-sol and gpt-5.5. All three give each kind of session its own text, as Antigravity has. The drafts that
were measured had 5,240 characters (all verbs), 2,206 (a step) and 1,288 (messages only). C keeps sessions, messages and missions in the first text.

**I recommend B.** Its first text says how to find a verb, which topic to read before which family, what asks the user,
which lines Harnu sends, and the safety rules. The topics are cut from the one guide, so there is no second copy to keep
true, and Claude, Copilot and Antigravity get the same bytes as today. Each verb's own description still says how to
call it, also when no topic was read.

- **The risk is real and not measured:** a fake model cannot show whether a real one reads the topic first. It needs a
  short check on a signed-in account, by you, before Codex is merged. If it fails for a family, its rules move to the first
  text: there are about 130 tokens of room on gpt-5.5 and 560 on gpt-6.1-sol.
- **To watch in the build:** `pty.ts` returns a client's own text before it adds the orchestrator's text or a mode's.
  For Codex both must still be added, or a promoted session loses its role.
- **A model Codex does not know stays big:** 226,052 characters with the short guide, for the tool definitions. Making that
  small would take verbs away, so I would leave it out of this unit. That is your decision.

## 8. How a test stops it growing back

1. **In CI, on the text:** at most 5,500 characters for the guide with all verbs, 3,000 for a step, 2,000 for messages
   only, 32,000 for a topic.
2. **In CI, on completeness:** each section of the guide is in a topic or on a list "not for Codex", and each verb is in a
   topic. So a new section fails until somebody places it. Claude's and Copilot's text is compared with the guide itself.
3. **With each new Codex version:** `request-size.mjs` on Codex's own catalog. It is to fail when Harnu adds more than
   8,500 characters, or when tool definitions are back in the request. CI has no Codex, so this one is run by hand.

## 9. What was built (way B, 2027-01-01)

The texts are `docs/harnu-features-codex.md`, `-step.md` and `-messages.md`. `src/main/providers/codex/guide.ts` cuts the
topics from `docs/harnu-features.md`. Real Codex 0.180.0, the same measurement:

| Harnu's part, tokens (characters) | gpt-6.1-sol   | gpt-5.5       | Target |
| --------------------------------- | ------------- | ------------- | ------ |
| A session you start               | 1,353 (5,977) | 1,784 (7,851) | 2,000  |
| One an agent starts               | 624 (2,525)   | 1,055 (4,399) | 1,500  |
| One for a mission step            | 936 (3,743)   | 1,367 (5,617) | 1,500  |

- All 15 topics come back whole with no question, in Ask, in Read only and under a profile that hides files. The longest
  has 20,500 characters.
- On gpt-5.5 `tool_search` finds each of Harnu's verbs by its name; on gpt-6.1-sol `ALL_TOOLS` lists them all.
- What Codex must never touch with a plain command (another stack's containers, a shelved worktree, the shared GitHub
  quota) is in the first text, not only in a topic: nobody reads `cleanup` before a `docker stop`. A test names each of
  these rules, so one that is taken out fails. It also fails when a section joins the list "not for Codex", or when a
  new paragraph of the guide joins a topic without a bold start.
- A model Codex does not know still gets every definition: 180,000 characters for a session you start.
- Results: `results/0.180.0/*-request-built-*.json`. Not measured: whether a real model reads a topic first.

## Repeat it

In `evals/t545-codex`, with a scratch folder `$S` outside `~/.codex`. Every Codex gets a throwaway home; no login is used.

```sh
mkdir -p $S/bodies; export SPIKE_DIR=$S BODIES_DIR=$S/bodies
MODELS=gpt-5.5 SCENARIOS=request-size.mjs ./run.sh       # also gpt-6.1-sol, a-local-model
MODEL=gpt-6.1-sol OUTSIDE_DIR=<a folder outside /tmp> SCENARIOS=request-ways.mjs ./run.sh   # also gpt-5.5
CLAUDE_BIN=$(command -v claude) SCENARIOS=request-size-claude.mjs ./run.sh
```

All passed: 48 checks on sizes, 30 on the ways, 2 on Claude Code. Results: `results/0.180.0/2027-01-01-request-*.json`.
`enabled_tools` was only seen to be accepted; whether it filters calls was not tried. Windows was not tried.
