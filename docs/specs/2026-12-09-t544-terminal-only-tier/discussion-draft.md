# Draft: the T544 demand discussion

For the operator to post in the repository's GitHub Discussions (category **Ideas**, or the closest
one). Harnu and its agents never post it. Once it is live, put its URL in
`UNMANAGED_DISCUSSION_URL` (`src/renderer/src/lib/unmanaged-clients.ts`), replacing the
`PLACEHOLDER-T544` value.

---

**Title:** Which coding CLI should Harnu support next, besides Claude Code?

**Body:**

Harnu manages Claude Code sessions: it tracks their state, routes their approvals to the Approval
Inbox, runs scheduled workers, and lets agents work across sessions. We are deciding whether to
support a second CLI, and which one.

Today, if you run another CLI in a Harnu folder terminal (for example `codex` or `aider`), Harnu
can show it as **Unmanaged** (Settings → General → "Show other agent CLIs as Unmanaged"). That
means a plain terminal: no state, no approvals, no workers. The badge on that terminal links here.

Harnu sends no telemetry, so this thread is how we measure demand. If you would use Harnu with
another CLI, please reply with:

1. **Which CLI** (Codex CLI, GitHub Copilot CLI, OpenCode, Aider, Gemini CLI, something else).
2. **What you would want Harnu to do with it**: state dots, approvals in the inbox, usage, scheduled
   workers, messages between sessions.
3. **How you run it today**: your OS and the CLI's version, if you can.

A 👍 on an existing reply counts too. We read every reply; the plan behind this question is in
`docs/specs/T545-agent-adapter-layer.md`, and the ways to help, such as sending fixtures from your
installed CLI, are in its §11.
