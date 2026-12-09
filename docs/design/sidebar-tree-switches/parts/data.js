/* parts/data.js — the sample workspace. Neutral names only (public repo). Edit this file to
 * change what the sidebar and the tab strips show; app.js renders it.
 *
 * folder:   { name, ring: idle|working|needs-input|errored|done, count, tabs, crown, open, checkouts? , sessions? }
 * checkout: { label, main, rail: working|needs-input|failed|undefined, tabs, folded, sessions }
 * session:  { id, title, dot: idle|working|needs-input|failed|stuck|done|parked|cloud, owed, crown, dim }
 */
window.MK_DATA = {
  folders: [
    {
      name: 'dotfiles',
      ring: 'idle',
      count: 2,
      tabs: 4,
      sessions: [
        { id: 'd1', title: 'Shell aliases for git worktrees', dot: 'idle' },
        { id: 'd2', title: 'Tidy the zsh prompt', dot: 'done' }
      ]
    },
    { name: 'Acme', ring: 'idle', count: 12, crown: true, sessions: [] },
    { name: 'web-api', ring: 'idle', count: 4, crown: true, sessions: [] },
    { name: 'portal', ring: 'idle', count: 5, sessions: [] },
    { name: 'api-gateway', ring: 'idle', count: 41, crown: true, sessions: [] },
    { name: 'ProjectAlpha', ring: 'idle', count: 15, crown: true, sessions: [] },
    {
      name: 'harnu',
      ring: 'working',
      count: 88,
      crown: true,
      open: true,
      /* the worktrees group under main: every non-main checkout, the idle ones and the shelved ones */
      worktrees: { open: false, idle: 31, shelved: 122 },
      checkouts: [
        {
          label: 'main',
          main: true,
          rail: 'working',
          tabs: 19,
          sessions: [
            { id: 's1', title: '[i] Interaction animation for cards', dot: 'idle', crown: true },
            { id: 's2', title: '[i] Artifacts in Harnu', dot: 'idle', owed: 2, crown: true },
            { id: 's3', title: '[i] Brainstorm', dot: 'idle', crown: true },
            { id: 's4', title: '[i] Folder list cache', dot: 'idle', owed: 4, crown: true },
            {
              id: 's5',
              title: '[i] Mission campaign for the launch',
              dot: 'idle',
              owed: 4,
              crown: true
            },
            { id: 's6', title: '[i] Harnu spec', dot: 'idle', owed: 7, crown: true },
            { id: 's7', title: '[i] Board write limit', dot: 'idle', crown: true },
            { id: 's8', title: '[i] Memory and dream', dot: 'idle', owed: 11, crown: true },
            { id: 's9', title: '[i] Missions redesign', dot: 'idle', owed: 2, crown: true },
            { id: 's10', title: '[i] Missions and Roadmap', dot: 'idle', owed: 2, crown: true },
            { id: 's11', title: '[i] Session prefix', dot: 'idle', crown: true },
            {
              id: 's12',
              title: '[i] CLI freeze on long output',
              dot: 'idle',
              owed: 3,
              crown: true
            },
            { id: 's13', title: 'Address review for Harnu', dot: 'idle', crown: true },
            { id: 's14', title: 'Board read cache', dot: 'idle' },
            { id: 's15', title: 'Delivery verifier for the card toast', dot: 'idle' },
            { id: 's16', title: 'Multipanel performance', dot: 'idle', crown: true },
            { id: 's17', title: 'Harnu features for the demo', dot: 'idle', crown: true },
            { id: 's18', title: 'Harnu mission step 3', dot: 'idle' },
            {
              id: 's19',
              title: 'Mockup of the Harnu sidebar',
              dot: 'working',
              crown: true,
              selected: true
            },
            { id: 's20', title: 'Status of my PRs', dot: 'idle', crown: true },
            {
              id: 's21',
              title: 'Slow terminal compared to a plain shell',
              dot: 'idle',
              owed: 3,
              crown: true
            },
            { id: 's22', title: 'Verify terminal line height', dot: 'idle' }
          ]
        },
        {
          label: 'card/your-move-store',
          tabs: 0,
          folded: true,
          sessions: Array.from({ length: 4 }, (_, i) => ({
            id: 'w1' + i,
            title: 'Your move store ' + (i + 1),
            dot: 'idle'
          }))
        },
        {
          label: 'card/mission-reads-board',
          folded: true,
          rail: 'needs-input',
          sessions: Array.from({ length: 4 }, (_, i) => ({
            id: 'w2' + i,
            title: 'Mission reads ' + (i + 1),
            dot: i === 0 ? 'needs-input' : 'idle'
          }))
        },
        {
          label: 'card/missions-v4-on-board',
          folded: true,
          sessions: Array.from({ length: 2 }, (_, i) => ({
            id: 'w3' + i,
            title: 'Missions v4 ' + (i + 1),
            dot: 'idle'
          }))
        },
        {
          label: 'card/your-move-judge',
          folded: true,
          sessions: Array.from({ length: 3 }, (_, i) => ({
            id: 'w4' + i,
            title: 'Your move judge ' + (i + 1),
            dot: 'idle'
          }))
        }
      ]
    }
  ],

  /* left tab group: the session tabs of the folder */
  leftTabs: [
    { id: 't-files', title: 'Files', glyph: 'list-tree' },
    { id: 't-road', title: 'roadmap', glyph: 'file-text' },
    { id: 's19', title: 'Mockup of the Harnu sidebar', dot: 'working', on: true },
    { id: 's1', title: '[i] Missions redesign', dot: 'idle' },
    { id: 't-bug', title: 'Board read cache', dot: 'idle' },
    { id: 's2', title: '[i] Artifacts in Harnu', dot: 'idle' },
    { id: 's3', title: '[i] Brainstorm', dot: 'idle' },
    { id: 't-web', title: 'about:blank', glyph: 'globe' },
    { id: 's20', title: 'Status of my PRs', dot: 'idle' }
  ],
  rightTabs: [
    { id: 'r1', title: 'contact-sheet.png', glyph: 'image' },
    { id: 'r2', title: 'report.md', glyph: 'file-text', on: true },
    { id: 'r3', title: 'features-presentation.md', glyph: 'file-text' }
  ],

  /* Needs you (dock) and the attention strip, shown in the needs-you state */
  needsYou: [
    { q: 'Allow `npm run build` in portal?', where: 'portal · Checkout flow tweaks' },
    { q: 'Which name should the new setting use?', where: 'harnu · Board write limit' }
  ],
  attention: [
    { title: 'Checkout flow tweaks', folder: 'portal', state: 'needs-input' },
    { title: 'Nightly import job', folder: 'api-gateway', state: 'failed' }
  ]
}
