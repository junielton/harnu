# Roadmap board

The roadmap board is a kanban for a repo's backlog, opened per folder — from the folder's context menu → **Roadmap board**, or from **Roadmap board** in the dots (`…`) menu at the right end of a tab strip (it opens the board for that group's folder). The board opens as a **tab** of that folder, next to your sessions, and when the folder is split into several groups, its group fills the main area so every column fits; press `Cmd/Ctrl+Shift+M` (or double-click the empty part of its strip) to bring the other groups back. Split it, move it or maximize it like any tab, and close it with its tab's `x`. Each folder has its own board, so switching folders never changes an open one: coming back, or showing its tab again, it has the same filter text, kind chips, grouping and scroll, and a New card you were writing is still in the dialog (Cancel or creating the card clears it); opening the board again from a menu brings its tab forward. Esc does not close it, and opening a session from a card leaves the board open. It's meant to be a shared space between you and any Claude sessions working on the repo: an agent can draft, refine, and reorganize cards on its own, but launching one as an actual running session always goes through a step you control.

## Columns and cards

Cards move through five columns: **Backlog → Ready → In progress → Review → Done.**
The board header shows an "N cards · M working" count at a glance — N is every
non-Done card that survives your current filters, M is how many bound sessions are
actively working right now, regardless of filtering.

Each card shows a live status dot mirroring the sidebar (working / needs you / stuck / idle) when it's bound to a running session, a title, who authored it (a bot icon for agent-drafted cards, a person icon for your own), and a handful of chips: a colored **kind** chip (bug is red, feature is accent-colored; scout/review/chore stay a quiet grey), **complexity**, dependency and evidence counts, and a readiness badge if something's missing before it can be dispatched. A card bound to a session also shows a short monospace session-id chip so you can tell two bound cards apart at a glance. A card that was launched through an approved manifest (see below) carries a small "manifest ✓" mark. If a card has open questions waiting on you (see below), it also shows a small `? N` chip counting only the ones still unanswered.

Since project memory is shared by every worktree of a repo, a busy board can span a dozen worktrees at once — so each card also carries a small **branch chip** showing which worktree it's tied to: a solid chip once a dispatch has actually run there, a dashed chip when Harnu is only guessing from a matching local branch name (never saved, just a hint), or the card's origin branch when neither is known. Opening the card's full detail shows both facts as separate rows — **Born in** (which worktree drafted the card) and **Executed in** (which worktree last ran it) — since they can legitimately differ (a card born on `main` dispatched into its own worktree, or re-dispatched into a different one later).

## Filtering, grouping, and Done

A filter bar sits right under the board header:

- **Search** filters cards live by id or title as you type. It always starts empty — it's never remembered between visits.
- **Kind chips** (bug, feature, chore, scout, review) let you dim out kinds you don't want to see right now. With every chip off, nothing is filtered — you see everything, same as if you'd never touched the chips.
- **Group** switches each column from a flat list to sections: **epic** groups cards under their parent card's id + title (cards without a parent land in an unlabeled group at the bottom), **kind** groups by kind, and **none** is the original flat list.
- **Hide done** collapses the Done column into a slim vertical rail showing its count (`Done · N`) instead of a full column — click the rail to expand it back, or flip the toggle. Either way, dragging a card onto Done — rail or expanded — is still blocked; Done is still reached only by Close.
- **Worktree** scopes the board to one branch — a card matches if it was either born there or executed there. Opening the board from a worktree (not the repo's main checkout) pre-selects that worktree's branch automatically, so you land on "just this worktree's work" without having to ask for it; the dropdown always shows what's active, and picking "All worktrees" clears it in one click.

Your kind-chip selection, group mode, and hide-done state are remembered per repo, so reopening the board on the same folder later picks up right where you left it. The **Worktree** scope is the one exception — it's never remembered; it always resets to the auto-selected worktree (or "All worktrees") the next time you open the board.

## Creating a card from the board

The **`+ New card`** button on the far right of the filter bar opens the same card
detail modal in create mode. Pick a **kind** (bug, feature, chore, scout, review)
and a **complexity** (trivial, simple, standard, complex), type a title, and the
body starts pre-filled with that kind's delegation-packet template — the same
template an agent's `create_card` uses. Switch the kind before you've touched the
body and it re-seeds with the new template; once you've started editing, switching
kind leaves your text alone. An [extension](extensions.md) can override a kind's
template pack-wide (every repo's board), falling back to Harnu's bundled one if
the extension's file goes missing.

The card is always born in **Backlog** — there's no way to create it directly into
any other column. Hitting **Create card** opens the fresh card straight into its
own detail view, so you can see exactly what got written before doing anything
else with it. Cancel, Esc, or clicking outside the modal discards the draft — if
you've already typed a title or changed the body, it asks first rather than
silently losing it.

## Answering a card's open questions

Open a card to see its full detail view. If it has an "Open questions" section, each
question shows either as an answered block (a green stripe, who answered it and when,
and the answer itself) or, if it's still open, the question text with a small text
box and a **Send** button. Typing an answer and hitting Send saves it straight to the
card — no separate save step — and the question flips to answered immediately. The
badge next to the section header always shows how many are still open; once it hits
zero the badge disappears.

## Generating a missing spec, PRD, or ADR

When a card is missing a doc its complexity tier requires (a **standard** card
without a spec, a **complex** card without a spec or PRD), its Docs row shows a
**Generate** button alongside a short hint about what it'll produce. Clicking it goes
through the exact same launch disclosure as dispatching the card itself — same model/
effort picker, same "where it runs" choice, same boot prompt shown verbatim — you
approve it the same way. The one difference: generating a doc never rebinds the
card's own session or moves it to In progress, since it's a side-task rather than
the card's actual dispatch. What the launched session actually does depends on the
card's complexity: a trivial or simple card would draft directly (though those tiers
never require a doc, so you won't see this button on them); a standard card gets a
complete draft immediately, with its assumptions spelled out and up to a few
follow-up questions parked in Open questions for you to answer later; a complex card
asks its questions first and holds off drafting until you've answered them.

## Moving cards

Drag a card between columns to move it manually. The one thing you can't do by dragging is drop a card onto **Done** — that column is reached only through the **Close** button on the card itself, never automatically, and never by an agent. Closing a card records it as complete, notes it in project memory, and — if a session was bound to it — archives that session for you (with an undo, in case you close the wrong one).

A move made **by someone else** on the open board shows a short notice in the bottom-right corner: when an agent moves a card, a dispatch starts one, or a pull request opening sends it to Review. It gives the card's new column ("T702 moved to In Progress", or "moved back to" when it went to an earlier column), a small two-column picture of a card sliding from one column to the other, the card's title and its id and column. The picture is the same for every move; it doesn't stand for your real columns. Your own moves (a drag, **Close**, the one-click fix on a stale card, the status change in the card window) show no notice: you just made them. There is at most one notice on screen: while it is showing, later moves fold into it ("3 cards moved") instead of stacking another, however far apart they land, and a new notice appears only after it has gone. If a drag puts **In progress** over its limit, you see the limit warning.

A card **created by someone else** on the open board shows its own notice ("T902 added to Backlog"), with a picture of a card appearing in the first column. That covers an agent's `create_card` and a mission step getting its card. Cards you create yourself show nothing, and neither do the cards already there when the board opens. Several new cards share one notice ("3 cards added to Backlog", with their ids). A new card and a moved card are reported in separate notices.

Both notices have buttons at the bottom: **Open card** opens that card's window, and **Open board** takes you to the board. A notice about several cards has **Open board** only. They are shortcuts: the notice still goes away on its own. With reduced motion turned on in your system, the pictures stay still and notices appear without sliding.

Moving a card into **Ready** doesn't start anything by itself. It just marks the card as eligible to run; actually launching it is a separate step, described next.

## Archiving and deleting cards

Open a card's detail view and you'll find **Archive** and **Delete** icon buttons next to Edit. Archive pulls the card off the board — reversible, no confirmation needed, and the toast that follows carries an Undo in case you archived the wrong one. Delete removes the card's file for good, so it asks you to confirm first. Both are disabled while a card is In progress, since its bound session keeps running regardless and removing the card mid-flight would lose the record of it — move it to Review first if you want to archive or delete it.

A session with [agent control](agent-control.md) enabled can do the same two things. Archiving runs directly, same as its other board-organizing actions, since it's reversible; deleting always stops to ask you first.

## From Ready to running

Dispatching a card — whether you drag it out of Ready yourself or a session proposes doing so — opens a disclosure showing exactly what would happen: the card's boot prompt verbatim, which model and effort level it would launch with, and where it would run (a plain session in the same folder, a fresh git worktree, or as a "teammate"). You approve that before anything actually starts.

When a session wants to launch several ready cards at once, it submits them as a single named batch (a "manifest") instead of asking once per card. That batch shows up in your [Approval Inbox](approval-inbox.md) as a checklist, in the order the session proposed running them — you can approve the whole thing, or uncheck individual cards to leave them alone rather than running. Only your approval actually clears cards to launch; a session drafting or reordering the batch never does.

If you edit a card's title, spec, or body after it's already been approved this way, that edit still goes through, but the approval is voided — the card falls back to asking again individually the next time something tries to dispatch it, rather than silently keeping the old approval.

## A card can be a step

A card can be the work of one step of a [mission](missions.md). It happens when the session that leads the mission hands a step to a session or worktree of its own: it starts the session for that step, or submits a dispatch batch that names the step, or you press **Dispatch** on a card that already is a step's. Harnu then creates the card in **Backlog** (or uses the card the step already had) and marks it with the mission, the milestone and the step (`mission`, `milestone` and `step` in the card's file; the board does not draw a chip for them yet). The card's body also carries the step's acceptance criteria, in a block between two comment lines that Harnu keeps up to date. Ask the session to change the criteria on the step rather than editing the block, because Harnu rewrites it.

A step the leading session does itself never gets a card, so small work does not fill the board. No session can set those marks with the usual card actions, and Harnu never moves such a card to **Done**: closing it stays yours, like every card.

## The In progress limit

The **In progress** column has a limit — 5 by default — shown as a small chip at the top right of the board (for example `In Progress 3/5`). It exists to keep you from supervising more agents than you can really watch, and it is what pauses a batch of approved cards when it is full: they wait for a free slot and start on their own once one opens.

Only **live work** counts toward the limit. A card holds a slot while its session has a running process, is parked to save memory, was active within the last week, or is still starting up. A card whose session never started, can't be found, or has been quiet for over a week doesn't count. Those cards stay where they are but get a grey **Stale** badge, with two one-click buttons underneath: **Move to Review** and **Move to Backlog**. Nothing moves on its own, and there is no button to send a card to Done — that is still your Close.

When the limit is full and approved cards are waiting, the chip turns warning-colored and reads `Paused · 5/5`, and you get one notice in the Activity bell naming the limit, how many slots are used and which cards hold them. You won't get the same notice again for the same situation.

Click the chip to see which cards are holding the slots and to change the limit with the − and + buttons (1 to 10). The limit is per repository, and a worktree under `.claude/worktrees/` shares its repository's value.

## A card moves to Review when its PR opens

When a dispatched card's branch gets an open pull request, Harnu moves the card from **In progress** to **Review** by itself and adds the PR number to the card's evidence (`pr:#48`). That frees its slot under the In progress limit, so a batch paused at the limit starts the next card. You get one line in the Activity bell saying which card moved and why.

Harnu notices the PR in two ways:

- **Right away**, when a Claude Code session that Harnu dispatched runs `gh pr create` itself.
- **Within a couple of minutes** for a card dispatched to its own worktree, whoever opens the PR on that card's branch: the browser, Codex or another agent, or you by hand. Harnu checks GitHub every 2 minutes (every 10 minutes when your GitHub budget runs low, and not at all while it is used up). It only checks repositories that have such a card In progress, so a quiet repository costs nothing.

A card dispatched into the folder itself (the default) works on whatever branch the folder is on, which may already have a PR, or get one from another session. Harnu can't tell whose PR that is, so it moves that card only when its own session runs `gh pr create`. Otherwise, move it to Review yourself.

A draft PR counts. A PR that is closed without merging does not move the card back; it waits in Review for you. A card in any column other than In progress is never touched, and nothing ever moves a card to **Done**: that is still your Close.

To turn it off for a repository, click the In progress chip and switch off **Move cards to Review when a PR opens**. It is on by default, set per repository, and a worktree shares its repository's choice. Moving a card to Review yourself works either way.

## A card's client

A card can name the client its session runs on: Claude Code by default, or the GitHub Copilot CLI or Codex CLI while you have it turned on as an experimental client. An agent sets it when it creates or edits the card, or on one entry of a manifest, and it cannot change once the card has a session. A Copilot card skips the routing table below. It launches with the model and effort the agent named on the card's manifest entry, written on the card when the manifest is approved, or else with Copilot's own defaults. The card records what it ran with, for example `dispatched-with: copilot · gpt-5-mini·high`, or `dispatched-with: copilot · default` when nothing was named.

If the card's client is unknown, turned off or does not run on your system yet (Codex on Windows), **Dispatch** shows an error toast that says why instead of starting anything, and a manifest that includes the card is refused as a whole, naming the card. The same happens when a card that is a mission step asks for Copilot or Antigravity, which have none of Harnu's agent verbs. Codex can work a mission step. A card cleared to run whose client you turn off before it drains fails with that reason in Activity.

The client can also refuse as the session starts, for example Codex in [a folder it does not trust yet](sessions.md#codex-cli-sessions-experimental). Harnu then shows why, leaves the card where it was, closes the row and removes the worktree it had made for the card. Do what the message says and dispatch the card again. Harnu does not try a card refused from a manifest again until the manifest is submitted again.

While a card on another client starts its session, nothing can dispatch it a second time: the board says that the card is already starting a session, and a manifest that includes it is refused.

## Model routing

Which model and effort level a card actually launches with comes from a routing table you configure yourself, per card kind (scout / bug / feature / chore get one set of defaults, review gets another), reachable from a folder's launch settings. A session can suggest a model or effort when it proposes a card or a dispatch batch, but that's only ever a hint shown to you — the table you've configured is what actually decides what launches. Once a card has been dispatched, it records which model/effort it actually ran with, so you can always check what really happened rather than relying on the suggestion.

## What agents can and can't do here

A Claude session with [agent control](agent-control.md) enabled for the folder can create cards, edit their fields, and move them between Backlog, Ready, and Review — directly, without asking you each time, the same way it can write to project memory. New cards always start in Backlog. What it can't do, ever: move a card straight to Done (that's exclusively your Close action) or into In progress (that only happens via a real dispatch), or launch a batch of work without your approval on the manifest. In short: an agent can organize the board freely, but only you can actually greenlight work running.

## What the columns guarantee — and what they don't

Every rule above (cards are born in Backlog, an agent can't move to Done or In progress, launching needs your approval) is enforced by the tools a session is told to use — not by the file on disk. A card is a plain markdown file at `.harnu/memory/roadmap/<slug>.md`, and that file is as editable as any other file in the repo. Harnu trusts what's written there: if a card's frontmatter says `status: done`, the board shows it as done, however it got written. The columns are a faithful mirror of the files, not a lock on them.

In practice this hasn't been a problem: cards you write by hand (which is how every card predating agent control got here) are exactly as valid as agent-created ones, and a well-behaved agent only ever touches a card through the create/update/move actions above, which is what keeps the provenance, validation, and approval stamps genuine. If you ever see a card whose history looks off — a status or approval that doesn't match anything that happened in a session or a drag on the board — that's a sign something edited the file directly instead of going through those actions, worth a look rather than something to route around.
