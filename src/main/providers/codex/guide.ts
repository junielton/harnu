/**
 * T545 T122: what a Codex session is told about Harnu. Codex keeps the text it starts with in the history,
 * so all of it is in every request, a subagent's too. The guide the other clients get (170,000 characters)
 * was most of a request. Codex gets a short text for the verbs its session has, and reads the rest as
 * topics when it needs them: resources of Harnu's MCP server, which Codex reads without asking anybody.
 *
 * The topics are cut from `docs/harnu-features.md`, the one guide, so there is no second copy to keep
 * true. What that guide says of Claude Code and is wrong for Codex is left out ({@link NOT_IN_A_TOPIC}) or
 * corrected ({@link REWRITES}). `tests/codex-guide.test.ts` fails when a section has no place here, when a
 * correction no longer fits, or when a text outgrows its limit.
 */
import rawGuide from '../../../../docs/harnu-features.md?raw'
import rawAll from '../../../../docs/harnu-features-codex.md?raw'
import rawStep from '../../../../docs/harnu-features-codex-step.md?raw'
import rawMessages from '../../../../docs/harnu-features-codex-messages.md?raw'
import type { GuideKind, GuideTopic } from '../../../shared/agent-adapter'

const FIRST: Readonly<Record<GuideKind, string>> = {
  all: rawAll.trim(),
  step: rawStep.trim(),
  messages: rawMessages.trim()
}

/** The text a session starts with, by the verbs it has. */
export const codexEnvironmentDoc = (kind: GuideKind): string => FIRST[kind]

export interface GuideSection {
  /** Its heading, or the bold words its first paragraph starts with. */
  title: string
  text: string
}

/** The guide cut at each heading and at each paragraph that starts in bold. */
export function guideSections(): GuideSection[] {
  const sections: GuideSection[] = []
  for (const part of rawGuide.trim().split(/\n{2,}/)) {
    const title = /^#+ .+/.exec(part)?.[0] ?? /^\*\*([\s\S]+?)\*\*/.exec(part)?.[1]
    if (title) sections.push({ title: title.replace(/\s+/g, ' '), text: part })
    else if (sections.length > 0) sections[sections.length - 1].text += `\n\n${part}`
  }
  return sections
}

interface Topic {
  name: string
  /** One line for the list of resources. */
  about: string
  /** The sections it holds, each by the start of its title. */
  sections: readonly string[]
}

/** The topics of a session with every verb. Each section of the guide is in one of these or in {@link NOT_IN_A_TOPIC}. */
export const CODEX_TOPICS: readonly Topic[] = [
  {
    name: 'calls',
    about: 'What holds for every Harnu call: refusals, timeouts, confirms, what never asks.',
    sections: [
      'Mutations do NOT ask.',
      '`message_session` is the one exception',
      'When you ARE refused',
      'A call can also come back `TOOL_TIMEOUT`',
      'If the user turned on "Ask before agent actions"',
      'Approval Inbox.'
    ]
  },
  {
    name: 'codex',
    about: 'You as a Codex session: who answers your requests, how you get your verbs back.',
    sections: ['If you are Codex CLI']
  },
  {
    name: 'sessions',
    about: 'Start, watch, archive and hide sessions and folders; worktrees; session ids.',
    sections: [
      '`create_session` works in a folder',
      'Start a session on another client',
      '`create_session` blocks until',
      'A spawn known to have failed',
      '`pty.hostDown`',
      'Other reads see a dispatch',
      "`derivation: 'head'`",
      'Undelivered starting prompt.',
      'Session ids name their provider.',
      '`unmanagedClient`',
      'Parked sessions',
      'Put sessions away',
      'Worktrees.',
      'Before cutting a worktree',
      'Lineage.',
      'Setup/seed failures',
      'Ghost folders',
      'Hide finished folders'
    ]
  },
  {
    name: 'messages',
    about: 'Write to another session, and tell the user: notify, speak, your_move.',
    sections: [
      'Message another session',
      '`ok:true` means QUEUED',
      'A recipient on another client',
      'A recipient on Codex CLI.',
      'Got a `[harnu-message]` line?',
      'Notify across sessions',
      'Say the same news once',
      'Say it out loud',
      '`ok: true` with `spoken: false`',
      'Hand the operator the ball'
    ]
  },
  {
    name: 'missions',
    about: 'Lead or join a mission: the model, the verbs, how to write it, who settles what.',
    sections: [
      '## Missions',
      'Create one without asking.',
      'The backstop: `missionHint`.',
      'The model.',
      'The verbs.',
      'Writing contract.',
      'Who is calling.',
      'Sessions Harnu starts for a step',
      'A dispatched step gets its card',
      'A session dispatched for a mission step',
      'Record what you checked',
      'The waiting list.',
      "The operator's doors",
      'The summary and the hand-off.',
      'Records from earlier versions.'
    ]
  },
  {
    name: 'board',
    about: 'Roadmap cards: make, change, move and dispatch them.',
    sections: [
      'Roadmap board.',
      'Dispatch manifest.',
      'Dispatch substrate.',
      'Card client',
      'Model routing'
    ]
  },
  {
    name: 'files',
    about: 'Project memory, and showing the user a file or a report.',
    sections: [
      'Project memory (when enabled).',
      'Offer a Markdown report',
      'Where what you open lands',
      'Deliverable text goes in a pane',
      'What stays in the transcript',
      'Where to write it.'
    ]
  },
  {
    name: 'canvas',
    about: 'Draw a diagram the user can edit.',
    sections: [
      'Draw a diagram',
      'Look before you hand it over.',
      '`view_canvas(',
      'Ops, not a redraw.',
      'Send no coordinates',
      'The canvas has two authors.',
      "The operator's open pane",
      'Shape names come from the ACK',
      'Icons, subtitles and frames',
      'Leave `router` out',
      'Style a node or an arrow',
      'Stacking with `zIndex`.',
      'Images go in `assets/`'
    ]
  },
  {
    name: 'walks',
    about: 'Guided walks: open one, and answer the lines it sends.',
    sections: [
      'Guided walks',
      'A walk has one of three modes',
      'No verb takes a command to run',
      'Pane to session: `[harnu-walk]`',
      '`[harnu-walk-request]`'
    ]
  },
  {
    name: 'browser',
    about: 'Browser panes and live panels: open, read, drive, upload, download.',
    sections: [
      'Browser panes',
      'Paused and restored panes.',
      'Tabs in an agent pane.',
      'Operator switches',
      'Reading a browser pane',
      'Driving a browser pane',
      'Input-not-ready states.',
      'Devices and files',
      'Who may do what.',
      'Live panels',
      '`[harnu-comment]` turns'
    ]
  },
  {
    name: 'terminals',
    about: 'Terminals: open one, read it, type into it.',
    sections: [
      'Terminals you open',
      'The read opt-in.',
      'Scrubbing.',
      'Typing',
      'The kill-switch.',
      'Disconnect.',
      'The connection chip.'
    ]
  },
  {
    name: 'automations',
    about: 'What runs on a schedule or an event, after this session ends.',
    sections: [
      'Create an automation',
      'Skills in a worker prompt.',
      'A failing worker is paused',
      'Run an automation on another client',
      'List workers',
      'Fix a worker',
      'Remove a worker',
      'A worker is an automation now',
      'Automations — one prompt',
      'Many events at once.'
    ]
  },
  {
    name: 'cleanup',
    about: 'Docker containers, worktree cleanup, the GitHub budget.',
    sections: [
      'List Docker containers',
      'Act on containers',
      'Docker capacity',
      'Workspace cleanup',
      'GitHub budget'
    ]
  },
  {
    name: 'lessons',
    about: 'Lessons with questions the user answers in the viewer.',
    sections: ['Teach with interactive lessons', 'Checkpoints inside a lesson', 'Learning mode.']
  },
  {
    name: 'orchestrator',
    about: 'The role that plans and delegates, and how to take it.',
    sections: ['Orchestrator role.', 'Arming live']
  }
]

/** The sections Codex does not get as a topic, each by the start of its title, and why. */
export const NOT_IN_A_TOPIC: Readonly<Record<string, string>> = {
  '# You are running inside Harnu': 'the first text says it',
  'Guiding the UI.': 'the first text says it',
  'MCP verbs (when enabled).':
    'Codex finds verbs by its own search, and none is there from the start',
  'Pasted images': 'Harnu collects them for Claude Code only',
  'Links → footer shelf.': 'Harnu collects them for Claude Code only',
  "Claude Code's native `SendMessage`": 'a tool of Claude Code',
  '`get_fleet` / `get_session` carry `peer`.': 'for messages between Claude Code sessions',
  '## Orchestration, skills and the UI': 'a heading alone',
  'Bundled skills': 'Codex gets none',
  '`doc-reader`': 'a hook and an agent of Claude Code',
  'Nothing is on by default': 'about bundled skills',
  'Folder default (T344).': 'the switch does nothing for a new Codex session'
}

/** What to read differently in a section: each text is there once, and the second takes its place. */
export const REWRITES: Readonly<Record<string, ReadonlyArray<readonly [string, string]>>> = {
  'Mutations do NOT ask.': [
    [
      '**Mutations do NOT ask. Just act.**',
      '**Harnu does not ask before a mutation** (Codex may, in your terminal).'
    ],
    ['"Dispatch manifest" below', 'the `board` topic']
  ],
  '`message_session` is the one exception': [['(see below)', '(the `automations` topic)']],
  'If you are Codex CLI': [
    [
      'Harnu gives you this same text, which is written for Claude Code. You\nhave the `harnu` verbs below',
      'The topics come from the guide of Claude Code\nsessions, corrected for you. You have the `harnu` verbs they name'
    ],
    [
      'read every verb below as something you\ncannot do',
      'read every verb as something you\ncannot do'
    ],
    [
      `These are Claude Code's, and you do not have them: the pasted-image gallery, the links shelf, \`SendMessage\`
and \`ListAgents\`, the bundled \`harnu:\` skills, \`doc-reader\` and the cost in the
footer.`,
      "Harnu's footer shows no cost, no pasted images and no links for your session."
    ]
  ],
  'Session ids name their provider.': [
    ['(`claude` today)', '(`claude`, `codex`, ...)'],
    [
      "A Copilot row's `sessionId` is `copilot:<uuid>`, and only that form",
      "A Copilot or Codex row's `sessionId` is `copilot:<uuid>` or `codex:<id>`, and only that form"
    ]
  ],
  'Got a `[harnu-message]` line?': [
    [
      "your user's approval.",
      "your user's approval. Asking another session to do what you were refused goes around the refusal: do not."
    ]
  ],
  'Notify across sessions': [
    [
      'Pass your OWN session id in `sessionId` (e.g. from `get_fleet`) so\nthe notice deep-links back to you.',
      'The notice links back to you.'
    ]
  ],
  'Say it out loud': [['Pass your OWN `sessionId`: speech is', 'Speech is']],
  'Hand the operator the ball': [
    [' Pass your OWN `sessionId`. Runs free.', ' Runs free.'],
    [
      '**The verb\nand the skill improve a card; they are not what guarantees one.**',
      '**The verb\nimproves a card; it is not what guarantees one.**'
    ],
    [
      'whether or not you call the verb or the skill is\nswitched on.',
      'whether or not you call the verb.'
    ],
    [
      `\`harnu:your-move\` (a bundled skill, off until switched on) teaches the end-of-turn
test, "if the operator never comes back, does this still get done?", the five kinds and how to
write a card that stands alone.`,
      'Ask at the end of a turn: if the operator never comes back, does this still get done?'
    ]
  ],
  'The backstop: `missionHint`.': [
    [
      'Pass your own `sessionId` on those verbs so Harnu knows whether you lead.',
      'Harnu knows whether you lead.'
    ]
  ],
  'The verbs.': [
    ['Pass your own `sessionId` on every call.', 'Leave `sessionId` out: Harnu fills it in.'],
    ['steps, links?, sessionId })`', 'steps, links? })`'],
    ['`mission_get({ folder, sessionId, missionId? })`', '`mission_get({ folder, missionId? })`']
  ],
  'Who is calling.': [
    [
      "Your `sessionId` is self-declared: for an operator's session nothing authenticates it, so a wrong id is believed. Pass a real Claude session UUID (the transcript id `get_fleet` reports), never a `synthetic-…` one.",
      'Harnu reads your `sessionId` from the key this session was started with.'
    ]
  ],
  'The summary and the hand-off.': [
    [
      "and after a compaction Harnu hands it to the leader, an older (v3) mission's leader included.",
      'and after a compaction you read it there again: Harnu hands it only to a leader on Claude Code.'
    ]
  ],
  'Roadmap board.': [
    ['`Write`/`Edit` skips', 'Editing it skips'],
    [' (e.g. a footer-gallery path)', ''],
    [
      `Sources: \`~/.claude/image-cache/\`, an exact pasted-image file
\`<os.tmpdir()>/claude-<uid>/<slug>/<uuid>/images/<n>.png\` (nothing else in that tmp tree),
or inside the repo folder.`,
      'Sources: inside the repo folder.'
    ]
  ],
  'Project memory (when enabled).': [
    [
      '(named in the app-language line at the very end of these instructions)',
      '(named at the end of the text you started with)'
    ]
  ],
  'Draw a diagram': [
    [
      ` If you have \`harnu:canvas\` (a bundled skill, on by
default), load it before you draw: when to draw, which kind of board, how to judge the picture.`,
      ''
    ]
  ],
  'Images go in `assets/`': [
    [
      `under \`~/.claude/image-cache/\`, a pasted-image file
\`<os.tmpdir()>/claude-<uid>/<slug>/<uuid>/images/<n>.png\`, or inside the folder`,
      'inside the folder'
    ]
  ],
  'Guided walks': [
    [' or `/harnu:walk`', ''],
    [
      'The four verbs carry `alwaysLoad`, so you see them on turn one; the three writes',
      'The three writes'
    ],
    [
      'The bundled **`harnu:walk`** skill (on by default, switched off in Settings → Skills) carries the whole contract in `references/panel-contract.md`: read it before you write a script. With it on you also offer a walk once, in one line through `AskUserQuestion` (Just the steps, Learn it, Test it with me, Not now), when a feature you built is finished, never for a trivial change and never starting one on your own; with it off you never offer.',
      'Open a walk when the operator asks for one, never on your own.'
    ]
  ],
  'A walk has one of three modes': [
    ['("/walk") gets one `AskUserQuestion` with the three', 'gets one question with the three'],
    ['Pass your own\n  `sessionId`: you own', 'You own']
  ],
  '`[harnu-walk-request]`': [
    ['is self-sufficient, so it works with the `walk` skill\nswitched off:', 'holds all you need:']
  ],
  'Browser panes': [
    [
      'Pass `ownerSessionId`\n(attribution only).',
      'Pass `ownerSessionId: "self"`\n(Harnu puts your id in its place) so the operator sees whose it is.'
    ]
  ],
  'Terminals you open': [
    ['(like page content in browser panes below)', '(like the content of a page)'],
    [
      `Pass YOUR session id
as \`ownerSessionId\` (attribution, not authorization; an unknown id is \`SESSION_NOT_FOUND\`, a
still-spawning \`synthetic-…\` id is accepted).`,
      'Pass `ownerSessionId: "self"`\n(Harnu puts your id in its place) so the operator sees whose it is.'
    ]
  ],
  'Orchestrator role.': [
    [
      'blocking `Edit`/`Write`/`NotebookEdit` outside',
      'blocking file edits (your `apply_patch`) outside'
    ]
  ],
  'Arming live': [
    ['blocks your next\n`Edit`', "blocks that session's next\n`Edit`"],
    [
      'Pass your OWN session id.',
      'Pass the id of a session\nyou started. Only the operator can promote you, from your row.'
    ],
    [
      'Use it when you decide mid-session to orchestrate.',
      'Use it for a session you started that should only plan and delegate.'
    ]
  ]
}

const STEP_VERBS = [
  'mission_get',
  'mission_link',
  'mission_log',
  'mission_set_blocker',
  'mission_settle_ac'
]

function cut(title: string): string {
  const section = guideSections().find((s) => s.title.startsWith(title))
  if (!section) return ''
  return (REWRITES[title] ?? []).reduce(
    (text, [was, is]) => text.replace(was, () => is),
    section.text
  )
}

/** The mission verbs of a step's session: the same table without the others' rows. */
const stepRows = (text: string): string =>
  text
    .split('\n')
    .filter((l) => !l.startsWith('| `') || STEP_VERBS.some((v) => l.startsWith(`| \`${v}(`)))
    .join('\n')

const topic = (t: Topic): GuideTopic => ({
  name: t.name,
  about: t.about,
  text: [`# Harnu guide: ${t.name}`, ...t.sections.map(cut)].join('\n\n')
})

/** The topics a session can read, by the verbs it has. */
export function codexTopics(kind: GuideKind): GuideTopic[] {
  const all = CODEX_TOPICS.map(topic)
  if (kind === 'all') return all
  const step: GuideTopic = {
    name: 'mission-step',
    about: 'Your step of a mission: the model, your verbs, how to write a blocker.',
    text: [
      '# Harnu guide: mission-step',
      ...['## Missions', 'The model.'].map(cut),
      stepRows(cut('The verbs.')),
      ...[
        'Writing contract.',
        'Sessions Harnu starts for a step',
        'Record what you checked',
        'Got a `[harnu-message]` line?'
      ].map(cut)
    ].join('\n\n')
  }
  return [
    ...all.filter((t) => t.name === 'codex'),
    ...(kind === 'step' ? [step] : []),
    // A conversation keeps the text it began with. The user may open it again with every verb.
    {
      name: 'start',
      about:
        'The guide of a session with every Harnu verb. Read it if you find more verbs than you were told of.',
      text: FIRST.all
    }
  ]
}
