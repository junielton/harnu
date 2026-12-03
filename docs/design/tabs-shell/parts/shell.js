/* The decided tabs shell: sidebar of PR 403, tab strips, pane bodies and the icon footer. */
const define = (name, render) =>
  customElements.define(name, class extends HTMLElement { connectedCallback() { if (!this.dataset.done) { this.dataset.done = '1'; render(this) } } })
const btn = (name, title, extra = '', cls = '') => `<button type="button" class="ib ${cls}" title="${title}" aria-label="${title}" ${extra}>${icon(name, 13)}</button>`

define('mk-ic', (el) => { el.innerHTML = icon(el.getAttribute('n'), Number(el.getAttribute('s') || 13)) })
define('mk-ring', (el) => { el.innerHTML = ring(el.getAttribute('s')) })

/* <mk-side level="quiet|one|busy|failed"> — the whole sidebar of PR 403 at one moment. */
define('mk-side', (el) => {
  const level = el.getAttribute('level') || 'quiet'
  atLevel(level, () => {
    el.innerHTML = `<aside class="sidebar" data-dsqa-part="sidebar">
      <div class="sidebar-list"><mk-toolbar state="default"></mk-toolbar><mk-attention></mk-attention><mk-tree state="default"></mk-tree></div>
      <mk-dock variant="folded"></mk-dock></aside>`
  })
  if (!Object.keys(levels[level]).length) el.querySelector('mk-attention').hidden = true
  if (!levels[level].a1) el.querySelector('[data-dsqa-part="needs-you"]').hidden = true
})

/* <mk-strip tabs="s1* s2 zsh"> — one group's tab strip. * marks the open tab. + only makes new things,
 * the dots hold the folder's views. The x keeps its 16px at rest, so hover moves nothing. */
const tabKinds = {
  s1: ['Sidebar fleet merge mockup', '<span class="dot working"></span>', true],
  s2: ['Browser tabs docs delta', '<span class="dot idle"></span>'],
  zsh: ['zsh', icon('terminal', 12)],
  spec: ['spec.md', icon('file', 12)],
  web: ['localhost:5173', icon('globe', 12)]
}
define('mk-strip', (el) => {
  const tabs = el.getAttribute('tabs').split(/\s+/).map((raw) => {
    const on = raw.endsWith('*')
    const key = raw.replace('*', '')
    const [name, glyph, mission] = tabKinds[key]
    const close = gotoOf(el, `close-${key}`)
    return `<div class="tab${on ? ' on' : ''}${name.length < 10 ? ' short' : ''}" role="tab" aria-selected="${on}" ${gotoOf(el, key)} data-dsqa-part="tab">
      <span class="tab-g">${glyph}</span><span class="truncate">${name}</span>
      ${mission && on ? `<button type="button" class="mpill" title="Mission: 2 of 5 steps done, 1 for you">2/5 ${icon('warning', 11)}1</button>` : ''}
      <button type="button" class="tab-x" title="Close tab" aria-label="Close ${name}" ${close}>${icon('x', 11)}</button></div>`
  })
  el.innerHTML = `<div class="strip" data-dsqa-part="tab-strip"><div class="tabs" role="tablist">${tabs.join('')}${btn('plus', 'New tab', gotoOf(el, 'plus'), el.hasAttribute('plus-on') ? 'on' : '')}</div>
    <span class="sp"></span>${btn('split', 'Split this group')}${btn('more', 'Views of this folder', gotoOf(el, 'more'), el.hasAttribute('more-on') ? 'on' : '')}</div>`
})

define('mk-claude', (el) => {
  const ask = el.getAttribute('v') === 'ask'
  el.innerHTML = `<div class="cc mono" data-dsqa-part="claude-body"><div class="cc-log">${ask
    ? `<p><i class="g">●</i> Read(migrations/003_limiter.ts)\n<span class="q4">  ⎿ 88 lines</span></p>
       <p><i class="g">●</i> Update(limiter.config.ts)\n<span class="q4">  ⎿ Added 12 lines, removed 4</span></p>
       <p><i>●</i> Step 3 moves the counters to Redis. It writes to the staging database.</p>
       <div class="cc-ask"><b>Bash(npm run migrate -- --step 3)</b>\nDo you want to proceed?\n<span class="cur">❯ 1. Yes</span>\n  2. Yes, and don't ask again for npm run migrate\n  3. No, tell Claude what to do differently</div>`
    : `<p><b>❯</b> help me with a sidebar mockup</p>
       <p><i>●</i> I'll read the sketch first, then build the screen on the approved tokens.</p>
       <p><i class="g">●</i> Read(design.md)\n<span class="q4">  ⎿ 345 lines</span></p>
       <p><i class="g">●</i> Write(parts/tree.js)\n<span class="q4">  ⎿ 540 lines</span></p>
       <p><i class="g">●</i> Bash(node check-mockup.mjs sidebar-redesign)\n<span class="q4">  ⎿ 0 errors · 0 warnings</span></p>
       <p class="ac">✻ Building screens/sidebar.html… <span class="q4">(38s · esc to interrupt)</span></p>`}</div>
    <div class="cc-in"><span class="ac">❯</span><span class="caret"></span></div></div>`
})
define('mk-doc', (el) => {
  el.innerHTML = `<div class="doc" data-dsqa-part="doc-body"><h4>Sidebar redesign</h4>
    <p>One folder header, then its checkouts, then the sessions of each.</p>
    <ul><li>No folder is nested inside another.</li><li>Row states live on the left bar.</li><li>Worktrees with no session fold into one row.</li></ul>
    <p class="q4">D-1 · Should the hover card show mission progress? Open.</p></div>`
})

/* <mk-ft level="quiet|one|busy|failed" fleet-on> — the Fleet is one icon in the colour of its most urgent
 * session; the tooltip says it in words. The left side follows the focused session. */
define('mk-ft', (el) => {
  const level = el.getAttribute('level') || 'quiet'
  const at = fleetAt(level)
  const n = (state) => at.filter((s) => s.status === state).length
  const words = [n('needs') && `${n('needs')} need${n('needs') === 1 ? 's' : ''} you`, n('errored') && `${n('errored')} failed`, `${n('working')} working`].filter(Boolean).join(', ')
  el.innerHTML = `<footer class="ft" data-dsqa-part="footer">
    <span class="fc" title="Model of the focused session">${icon('cpu', 12)}Opus 5.5</span><span class="fc" title="Effort">${icon('zap', 12)}high</span>
    <span class="fc" title="Context used">${icon('gauge', 12)}23%</span><span class="fc mono" title="Branch">${icon('branch', 12)}main</span>
    <span class="sp"></span>${btn('fleet', `Fleet: ${words}`, `${gotoOf(el, 'fleet')} aria-expanded="${el.hasAttribute('fleet-on')}" data-dsqa-part="fleet-entry"`, `ft-b fleet-i ${at[0].status} ${el.hasAttribute('fleet-on') ? 'on' : ''}`)}
    ${btn('clock', 'Scheduler', '', 'ft-b')}${btn('cleanup', 'Cleanup: 4 need review', '', 'ft-b')}${btn('github', 'GitHub: 3,202 calls left', '', 'ft-b')}${btn('usage', 'Usage: 27% of the week', '', 'ft-b')}
    <button type="button" class="ib ft-b ft-bell" title="Activity: 2 new" aria-label="Activity: 2 new">${icon('bell', 13)}<span class="bell-n"></span></button></footer>`
})
