# Scheduler

The Scheduler is now **Automations**, and what it called a _worker_ is now an _automation_. The guide moved to [Automations](automations.md). Each heading below keeps an old link working and points at the part of the new page that replaced it.

## What a worker actually is

See [What an automation actually is](automations.md#what-an-automation-actually-is).

## Opening it

See [Opening it](automations.md#opening-it).

### Reading the list

See [Your automations](automations.md#your-automations) and [Needs you](automations.md#needs-you).

### Pinning your own workers

Pins are gone: the Automations screen orders automations by project or by subject. See [Your automations](automations.md#your-automations).

## Creating a worker

See [Creating an automation](automations.md#creating-an-automation).

### The fields

See [The fields](automations.md#the-fields).

## Naming a skill in the prompt

See [Naming a skill in the prompt](automations.md#naming-a-skill-in-the-prompt).

## Agents can create workers too

See [Agents can create automations too](automations.md#agents-can-create-automations-too).

## Workers on another client (experimental)

With the GitHub Copilot CLI turned on in **Settings → Clients**, a session can create a worker that runs on Copilot instead of Claude Code. There is no client picker in the worker form yet, so today such a worker always comes from a session (see [Agent control](agent-control.md#creating-a-scheduler-worker)). You can still tell it apart: its row ends with a small robot icon, and its detail shows a **Runs with Copilot CLI** badge. On such a worker the Settings tab shows the model as plain text, because the Claude model choices would be refused.

What a Copilot worker can and cannot do:

- **`observe` only.** Copilot runs it under its own exact list of read-only tools: viewing, searching and listing files, skills, and fetching web pages only if you turned **Network access** on. It also gets the same Harnu read verbs as a Claude worker. An `act` worker on Copilot is refused.
- **Its own model names.** It needs a Copilot model, such as `claude-haiku-4.5` or `auto`. A Claude Code name like `haiku` is refused rather than guessed at. The same holds the other way: a session that moves the worker back to Claude Code has to give it a Claude model, so a Copilot name never reaches Claude Code. The worker's effort setting is ignored on Copilot: it runs at the model's own effort, because Copilot refuses to start when a model doesn't take one.
- **No Harnu extras.** Copilot ticks get no Harnu skills, no companion mod, no hooks and no system prompt. A prompt that names a skill is created, but the skill is reported as not found.
- **Only after Harnu has checked the installed Copilot.** Harnu trusts Copilot's read-only tool list only once it has read the installed CLI's help pages and found every flag the worker relies on. Until then, because Copilot is not installed or its help pages did not answer, creating a Copilot worker, or changing its client, mode, model or system prompt, is refused with **CLIENT_UNCHECKED**, and the message says what to do: install Copilot, or make sure `copilot --help` runs in a terminal, then try again. Harnu checks again on each attempt. Other changes still save: you can rename a Copilot worker, pause it or edit its prompt while Copilot is unchecked.
- **If you turn Copilot off, or it is not installed on this computer**, its workers stay on but every tick is recorded as **skipped**. A skipped tick never counts toward a pause.
- **If Copilot is installed but Harnu cannot check it** (its help pages time out or come back unreadable), a tick starts nothing and is recorded as an **error** that begins with `CLIENT_UNCHECKED`. Like any error, it counts toward the worker's pause.
- **If a client stops being able to run a worker on its own** (its CLI is missing, or an update dropped a flag the worker relies on), the ticks are skipped the same way and the Activity bell gets one warning, at most once a week per worker. Turning a client off yourself sends no warning.

If you change a Copilot worker in a way Copilot can't run (for example switching it to `act`), the save is refused. A red line under the title says why, and the fields go back to what was saved.

## `observe` vs `act` — read this before you flip the switch

See [`observe` vs `act`](automations.md#observe-vs-act-read-this-before-you-flip-the-switch).

## What a cadence actually costs

See [What a cadence actually costs](automations.md#what-a-cadence-actually-costs).

## The three real limits

See [The three real limits](automations.md#the-three-real-limits).

## When a worker fails: Paused is not Off

See [When an automation fails](automations.md#when-an-automation-fails-paused-is-not-off).

## Network access is opt-in

See [Network access is opt-in](automations.md#network-access-is-opt-in).

## Extra read commands are retired

See [Extra read commands are retired](automations.md#extra-read-commands-are-retired).

## Reading a worker's history

See [Reading an automation's history](automations.md#reading-an-automations-history).

## Old delivery watchdogs: review and remove them

See [Old delivery watchdogs](automations.md#old-delivery-watchdogs-review-and-remove-them).

## Deciding how much you want to hear

See [Deciding how much you want to hear](automations.md#deciding-how-much-you-want-to-hear).
