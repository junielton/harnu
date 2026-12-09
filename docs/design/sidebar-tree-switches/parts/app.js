/* parts/app.js — the whole Harnu window as it is on main today, rendered from parts/data.js.
 * Behaviour mirrors the app: fold a folder or a checkout, select a session (its tab comes to the
 * front), close a tab, the collapse-all cycle, hide and show the sidebar, Needs you open/close.
 * The screen state (?state=) picks: default | compact | needs-you | flat | sidebar-hidden. */
;(() => {
  const D = window.MK_DATA
  const ico = window.ico
  const state = new URLSearchParams(location.search).get('state') || 'default'
  const esc = (s) =>
    String(s).replace(
      /[&<>"]/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]
    )

  const ui = {
    selected: null,
    sidebarHidden: state === 'sidebar-hidden',
    collapseLevel: 0,
    needsYouOpen: state === 'needs-you',
    activeGroup: 'left'
  }
  for (const f of D.folders)
    for (const c of f.checkouts || [])
      for (const s of c.sessions) if (s.selected) ui.selected = s.id

  /* the proposals of this round, each one an opt-in switch in Settings → Sidebar (all off = main today) */
  const PREFS_KEY = 'mk.harnu-current.prefs'
  const prefs = Object.assign(
    { deepIndent: false, groupWorktrees: false, worktreeRail: false },
    JSON.parse(localStorage.getItem(PREFS_KEY) || '{}')
  )
  const savePrefs = () => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  ui.settingsOpen = state === 'settings'
  ui.settingsTab = 'sidebar'
  if (state === 'needs-you') {
    const pf = D.folders.find((f) => f.name === 'portal')
    pf.ring = 'needs-input'
    pf.open = true
    pf.sessions = [
      { id: 'p1', title: 'Checkout flow tweaks', dot: 'needs-input' },
      { id: 'p2', title: 'Header spacing', dot: 'idle' }
    ]
    const ag = D.folders.find((f) => f.name === 'api-gateway')
    ag.ring = 'errored'
  }

  /* ---------- sidebar ---------- */
  const vslot = (count, open) =>
    `<span class="vslot" ${open !== undefined ? 'data-foldable' : ''}><span class="cnt">${count ?? ''}</span>${
      open !== undefined
        ? `<span class="chev">${ico(open ? 'chevron-up' : 'chevron-down', 14, 1.6)}</span>`
        : ''
    }</span>`
  const tabcount = (n) =>
    n > 0
      ? `<span class="tabcount" title="${n} open tabs">${ico('columns-2', 11, 1.6)}${n}</span>`
      : ''
  const ring = (r) =>
    `<span class="ring ring--${r}" role="img" aria-label="${r}"><span class="trk"></span>${r === 'working' ? '<span class="arc"></span>' : ''}<span class="dot"></span></span>`

  const statusGlyph = (dot) => {
    if (dot === 'cloud') return ico('cloud', 11, 1.6)
    if (dot === 'parked') return ico('moon', 11, 1.6)
    if (dot === 'done') return ico('check', 11, 1.8)
    return `<span class="sd ${dot}"></span>`
  }

  const sessionRow = (s, last) => `
    <button class="row ss guide" data-row-bar="session" data-session="${s.id}" ${ui.selected === s.id ? 'data-selected="true"' : ''} ${last ? 'data-guide-last="true"' : ''} ${s.dim ? 'data-dim' : ''} title="${esc(s.title)}">
      <span class="st">${statusGlyph(s.dot)}</span>
      <span class="lbl-wrap"><span class="lbl truncate">${esc(s.title)}</span></span>
      ${s.owed ? `<span class="owed" title="${s.owed} things the mission owes you">${ico('triangle-alert', 11, 1.7)}<span>${s.owed}</span></span>` : ''}
      <span class="islot">${s.crown ? ico('crown', 12, 1.6, 'crown') : ''}</span>
    </button>`

  const sessions = (list) => list.map((s, i) => sessionRow(s, i === list.length - 1)).join('')

  const checkout = (f, c, ci) => {
    const hasRows = c.sessions.length > 0
    const count = c.folded && hasRows ? c.sessions.length : undefined
    return `
    <div class="ck-group" ${c.rail ? `data-rail="${c.rail}"` : ''}>
      <button class="row ck" data-row-bar="checkout" data-fold-checkout="${f.name}:${ci}" aria-expanded="${!c.folded}">
        ${ico(c.main ? 'house' : 'git-branch', 13, 1.6)}
        <span class="lbl truncate grow">${esc(c.label)}</span>
        ${tabcount(c.tabs || 0)}
        ${vslot(count, hasRows ? !c.folded : undefined)}
      </button>
      ${hasRows ? `<div class="disc" data-open="${!c.folded}"><div class="disc-c">${sessions(c.sessions)}</div></div>` : ''}
    </div>`
  }

  /* main stays on top; every other checkout, the idle count and Shelved fold under one Worktrees row */
  const checkouts = (f) => {
    const list = f.checkouts.map((c, i) => ({ c, i }))
    const main = list
      .filter((x) => x.c.main)
      .map((x) => checkout(f, x.c, x.i))
      .join('')
    const wt = prefs.groupWorktrees ? f.worktrees : null
    if (!wt) return list.map((x) => checkout(f, x.c, x.i)).join('')
    const rest = list.filter((x) => !x.c.main)
    const total = rest.length + (wt.idle || 0) + (wt.shelved || 0)
    /* the group rail says the worst live state inside it: failed > needs-input > working */
    const dots = rest.flatMap((x) => x.c.sessions.map((s) => s.dot))
    const rail = !prefs.worktreeRail
      ? ''
      : dots.some((d) => d === 'failed' || d === 'stuck')
        ? 'failed'
        : dots.includes('needs-input')
          ? 'needs-input'
          : dots.includes('working')
            ? 'working'
            : ''
    const chev = (open) =>
      `<span class="ck-chev">${ico('chevron-right', 12, 1.8, open ? 'is-open' : '')}</span>`
    return `${main}
    <div class="wt-group">
      <div class="ck-group wt-rail" ${rail ? `data-rail="${rail}"` : ''}><button class="row ck wt-head" data-row-bar="checkout" data-fold-worktrees="${esc(f.name)}" aria-expanded="${!!wt.open}" title="${total} worktrees">
        ${chev(wt.open)}
        <span class="eyebrow">Worktrees</span><span class="eyebrow" aria-hidden="true">·</span><span class="wt-n">${total}</span>
      </button></div>
      <div class="disc" data-open="${!!wt.open}"><div class="disc-c">
        ${rest.map((x) => checkout(f, x.c, x.i)).join('')}
        ${wt.idle ? `<button class="row ck wt-idle" data-row-bar="checkout">${ico('git-branch', 13, 1.6)}<span class="lbl truncate grow">${wt.idle} idle worktrees</span></button>` : ''}
        ${wt.shelved ? `<button class="row ck wt-shelved" data-row-bar="checkout" title="${wt.shelved} shelved worktrees — branches and sessions kept">${chev(false)}${ico('archive', 12, 1.6)}<span class="eyebrow">Shelved</span><span class="eyebrow" aria-hidden="true">·</span><span class="wt-n">${wt.shelved}</span></button>` : ''}
      </div></div>
    </div>`
  }

  const folder = (f) => {
    const open = !!f.open
    const rows = f.checkouts ? checkouts(f) : sessions(f.sessions || [])
    const foldable = (f.checkouts && f.checkouts.length) || (f.sessions && f.sessions.length)
    return `
    <section data-folder="${esc(f.name)}">
      <div class="row fh" data-row-bar="header" data-fold-folder="${esc(f.name)}" ${f.current ? 'data-current="true"' : ''}>
        <span class="fh-sel">
          ${ring(f.ring)}
          <span class="truncate grow">${esc(f.name)}</span>
          ${tabcount(f.tabs || 0)}
          ${f.crown ? `<span class="sig-crown" title="New sessions start as Orchestrator">${ico('crown', 11, 1.6)}</span>` : ''}
        </span>
        <button class="fh-focus" title="Focus on this folder" aria-label="Focus on ${esc(f.name)}" data-noop>${ico('target', 13, 1.6)}</button>
        ${vslot(open ? undefined : f.count, foldable ? open : undefined)}
      </div>
      <div class="disc" data-open="${open}"><div class="disc-c"><div class="ck-body">${rows}</div></div></div>
    </section>`
  }

  const attention = () =>
    state !== 'needs-you'
      ? ''
      : `<section class="att">
      <button class="att-head">${ico('chevron-right', 12, 1.8)}<span>Needs attention</span> <span class="n">${D.attention.length}</span></button>
      ${D.attention
        .map(
          (a) => `<button class="att-row">
          <span class="ring ring--${a.state === 'failed' ? 'errored' : 'needs-input'}"><span class="trk"></span><span class="dot"></span></span>
          <span class="t truncate grow">${esc(a.title)}</span><span class="f truncate">${esc(a.folder)}</span></button>`
        )
        .join('')}
    </section>`

  const needsYou = () =>
    state !== 'needs-you'
      ? ''
      : `<section class="dock-sec" data-island data-open="${ui.needsYouOpen}" data-dock="needs-you">
      <button class="dock-head" data-toggle-needs-you><span class="truncate">Needs you</span> <span class="n">${D.needsYou.length}</span> <span class="age">4 min</span>${ico('chevron-right', 12, 1.8)}</button>
      <div class="dock-body">${D.needsYou
        .map(
          (n) =>
            `<button class="ny-row"><span class="d"></span><span style="display:flex;flex-direction:column;gap:2px;min-width:0"><span class="q">${esc(n.q)}</span><span class="w">${esc(n.where)}</span></span></button>`
        )
        .join('')}</div>
    </section>`

  const sidebar = () => `
    <aside class="sidebar" ${ui.sidebarHidden ? 'hidden' : ''} data-dsqa-part="sidebar">
      <div class="sb-list" data-island>
        <header class="sb-head" role="toolbar" data-dsqa-part="toolbar">
          <button class="tb hide" data-hide-sidebar data-goto="shell?state=sidebar-hidden" title="Hide the sidebar" aria-label="Hide the sidebar">${ico('panel-left-close', 14, 1.7)}</button>
          <button class="tb" title="Rescan folders" aria-label="Rescan folders">${ico('refresh-cw', 14, 1.7)}</button>
          <button class="tb" data-collapse-all title="Collapse all" aria-label="Collapse all">${ico(ui.collapseLevel < 2 ? 'chevrons-down-up' : 'chevrons-up-down', 14, 1.7)}<span class="dots">${'<i></i>'.repeat(ui.collapseLevel + 1)}</span></button>
          <button class="tb hidden-n" title="Hidden folders" aria-label="60 hidden folders">${ico('eye-off', 14, 1.7)}<span class="tnum">60</span></button>
          <span class="sb-sep"></span>
          <button class="tb" title="Jump to…" aria-label="Jump to">${ico('search', 14, 1.5)}</button>
        </header>
        ${attention()}
        <div class="tree" data-dsqa-part="tree">${D.folders.map(folder).join('')}</div>
      </div>
      ${needsYou()}
      <footer class="sb-dock" data-island>
        <div class="sb-dock-row">
          <button class="addf">${ico('plus', 13, 1.6)}<span>Add folder</span></button>
          <button class="tb" title="Settings" aria-label="Settings" data-open-settings>${ico('settings', 14, 1.5)}</button>
        </div>
      </footer>
    </aside>
    ${ui.sidebarHidden ? '' : '<div class="divider" role="separator" aria-orientation="vertical"></div>'}`

  /* ---------- tab groups ---------- */
  const tab = (t) => `
    <div class="tab" role="tab" data-tab="${t.id}" ${t.on ? 'data-on' : ''} title="${esc(t.title)}">
      <span class="gl">${t.glyph ? ico(t.glyph, 12, 1.75) : `<span class="sd ${t.dot || 'idle'}"></span>`}</span>
      <span class="tt truncate">${esc(t.title)}</span>
      <button class="x" data-close-tab="${t.id}" title="Close tab" aria-label="Close tab">${ico('x', 11, 2)}</button>
    </div>`

  const strip = (side, tabs, first) => `
    <div class="strip" data-dsqa-part="tab-strip">
      ${first && ui.sidebarHidden ? `<button class="show-sb" data-show-sidebar data-goto="shell?state=default" title="Show the sidebar" aria-label="Show the sidebar">${ico('panel-left-open', 13, 1.75)}</button>` : ''}
      <div class="tabs-area">
        <div class="tabs" role="tablist">${tabs.map(tab).join('')}</div>
        <span class="plus"><button class="sbtn" title="New…" aria-label="New">${ico('plus', 13, 1.75)}</button></span>
        <span class="fill"></span>
      </div>
      <button class="sbtn" title="Split" aria-label="Split">${ico('square-split-horizontal', 13, 1.75)}</button>
      <button class="sbtn" title="Folder views" aria-label="Folder views">${ico('ellipsis', 13, 1.75)}</button>
    </div>`

  const currentTitle = () => (D.leftTabs.find((t) => t.on) || {}).title || ''

  const term = () => `<div class="term"><span class="dim">  └ Allowed by auto mode</span>
<span class="u">› ${esc(currentTitle().toLowerCase())}</span><span class="bul">●</span> Bash(cd ~/Workspace/harnu; ls docs/design)
  └ <span class="dim">tabs-shell/  sidebar-redesign/  mission-dropdown/</span>
    <span class="dim">… +12 lines (ctrl+o to expand)</span>

<span class="bul">●</span> Reading the real sidebar components before building the model.

<span class="bul">●</span> Write(.harnu/out/harnu-current/mockup.css)
  └ <span class="dim">Wrote 214 lines</span>

<span class="acc">✻ Pollinating…</span> <span class="dim">(35s · ↓ 3.1k tokens)</span>
<div class="box">›</div><span class="auto">⏵⏵ auto mode on</span> <span class="dim">(shift+tab to cycle) · esc to interrupt</span></div>`

  const md = () => `<div class="md-bar">${ico('file-text', 12, 1.75)}<span>report.md</span></div>
    <div class="md"><h1>Missions and Roadmap: how one gives evidence to the other</h1>
    <p>Seven agents: four on research, two on brainstorm and one adversarial critic.</p>
    <h2>Summary</h2>
    <ul><li><b>The card and the mission barely talk.</b> The mission reads only the card column and its <code>executedIn</code> branch.</li>
    <li><b>The "without evidence" notice shows on every card.</b> Only one button records evidence.</li>
    <li><b>The strong link already exists in the code</b>, but only missions use it.</li>
    <li><b>Recommendation: five small units that only read and propose.</b></li></ul>
    <h2>What exists today</h2>
    <p>Card to evidence: only commits ahead of <code>main</code>, recorded by the Move to Review button.</p></div>`

  const groups = () => `
    <div class="groups">
      <section class="group wide" data-island ${ui.activeGroup === 'left' ? 'data-active' : ''} data-group="left">
        ${strip('left', D.leftTabs, true)}
        <div class="body">${term()}</div>
      </section>
      <div class="divider" role="separator" aria-orientation="vertical"></div>
      <section class="group" data-island ${ui.activeGroup === 'right' ? 'data-active' : ''} data-group="right">
        ${strip('right', D.rightTabs, false)}
        <div class="body">${md()}</div>
      </section>
    </div>`

  /* ---------- footer ---------- */
  const footer = () => `
    <footer class="foot" data-dsqa-part="footer">
      <span class="chip">${ico('cpu', 12, 1.6)}Opus 5.5</span>
      <span class="orch">${ico('crown', 10, 1.8)}Orchestrator</span>
      <span class="chip mono">${ico('git-branch', 12, 1.6)}main</span>
      <span class="chip">${ico('dollar-sign', 12, 1.6)}0.00</span>
      <span class="right">
        <button class="fi green" title="Fleet: all sessions working" aria-label="Fleet">${ico('layers', 13, 1.7)}</button>
        <button class="fi" title="Claude status" aria-label="Claude status"><span class="sdot"></span></button>
        <button class="fi" title="Memory" aria-label="Memory">${ico('gauge', 13, 1.7)}</button>
        <button class="fi" title="Scheduler" aria-label="Scheduler">${ico('clock', 13, 1.7)}</button>
        <button class="fi warn" title="Cleanup" aria-label="Cleanup">${ico('recycle', 13, 1.7)}</button>
        <button class="fi" title="GitHub API budget" aria-label="GitHub API budget">${ico('github', 13, 1.7)}</button>
        <button class="fi" title="Plan usage" aria-label="Plan usage">${ico('chart-column', 13, 1.7)}</button>
        <button class="fi warn" title="Activity" aria-label="Activity">${ico('bell', 13, 1.7)}<span class="badge"></span></button>
      </span>
    </footer>`

  /* ---------- settings dialog (SettingsDialog.vue anatomy) ---------- */
  const TABS = [
    'General',
    'Keyboard Shortcuts',
    'Interceptor',
    'Appearance',
    'Sidebar',
    'Startup',
    'Claude config',
    'Endpoints',
    'Remote notifications',
    'Voice',
    'MCP',
    'Skills',
    'Mods',
    'Memory',
    'Hibernation policy',
    'Your move',
    'Usage history',
    'GitHub API',
    'Changelog',
    'Claude Code',
    'Cleanup',
    'Containers',
    'PR Stack'
  ]
  const toggle = (key, on, disabled) =>
    `<button type="button" role="switch" class="sw" aria-checked="${on}" ${disabled ? 'disabled' : ''} data-pref="${key}" aria-label="${key}"><span class="sw-k"></span></button>`
  const settingRow = (key, label, hint, opts = {}) => `
    <div class="set-row ${opts.sub ? 'set-sub' : ''}" ${opts.disabled ? 'data-disabled' : ''}>
      <div class="set-txt"><div class="set-lbl">${label}</div><p class="set-hint">${hint}</p></div>
      ${toggle(key, !!prefs[key] && !opts.disabled, opts.disabled)}
    </div>`
  const sidebarPane = () => `
    <section class="set-sec">
      <div class="set-eyebrow">Tree</div>
      ${settingRow('deepIndent', 'Deeper indent', 'Checkouts and their sessions sit 4 px further in. The tree guide and the selected bar move with them.')}
    </section>
    <section class="set-sec">
      <div class="set-eyebrow">Worktrees</div>
      ${settingRow('groupWorktrees', 'Group worktrees under main', 'Main stays on top. Every other checkout, the idle worktrees and Shelved fold under one Worktrees row.')}
      ${settingRow('worktreeRail', 'Show state on the Worktrees row', 'The row takes the bar of the worst session inside: failed, then needs input, then working.', { sub: true, disabled: !prefs.groupWorktrees })}
    </section>`
  const settings = () =>
    !ui.settingsOpen
      ? ''
      : `<div class="set-backdrop" data-close-settings-bg>
      <div class="set-dlg" role="dialog" aria-modal="true" aria-labelledby="set-title" data-dsqa-part="settings">
        <header class="set-head"><h2 id="set-title">Settings</h2>
          <button class="set-x" type="button" aria-label="Close settings" title="Close" data-close-settings>${ico('x', 14, 1.5)}</button></header>
        <div class="set-mid">
          <nav class="set-nav">
            <div class="set-search">${ico('search', 13, 1.8)}<input type="text" placeholder="Search settings..." aria-label="Search settings..."></div>
            <div class="set-tabs" role="tablist" aria-orientation="vertical">
              ${TABS.map((t) => `<button type="button" role="tab" class="set-tab" aria-selected="${t.toLowerCase() === ui.settingsTab}" ${t === 'Sidebar' ? 'data-settings-tab="sidebar"' : 'data-noop'}>${t}</button>`).join('')}
            </div>
          </nav>
          <div class="set-pane">${sidebarPane()}</div>
        </div>
      </div>
    </div>`

  /* ---------- render + behaviour ---------- */
  customElements.define(
    'mk-app',
    class extends HTMLElement {
      connectedCallback() {
        document.documentElement.dataset.theme = this.getAttribute('theme') || 'github-dark'
        document.documentElement.dataset.floating = state === 'flat' ? 'off' : 'on'
        document.documentElement.dataset.density = state === 'compact' ? 'compact' : 'comfortable'
        this.applyPrefs()
        this.render()
        this.addEventListener('click', (e) => this.onClick(e))
      }
      applyPrefs() {
        document.documentElement.toggleAttribute('data-deep-indent', prefs.deepIndent)
      }
      render() {
        const scroll = this.querySelector('.tree')?.scrollTop || 0
        const paneScroll = this.querySelector('.set-pane')?.scrollTop || 0
        this.innerHTML = `<div class="app"><div class="columns">${sidebar()}<main class="main">${groups()}</main></div>${footer()}</div>${settings()}`
        const pane = this.querySelector('.set-pane')
        if (pane) pane.scrollTop = paneScroll
        const tree = this.querySelector('.tree')
        if (tree) tree.scrollTop = scroll
      }
      findSession(id) {
        for (const f of D.folders) {
          for (const s of f.sessions || []) if (s.id === id) return s
          for (const c of f.checkouts || []) for (const s of c.sessions) if (s.id === id) return s
        }
      }
      onClick(e) {
        if (e.target.hasAttribute && e.target.hasAttribute('data-close-settings-bg')) {
          ui.settingsOpen = false
          return this.render()
        }
        const t = e.target.closest('button, [data-fold-folder], [data-tab]')
        if (!t) return
        if (t.hasAttribute('data-noop')) return e.stopPropagation()
        if (t.hasAttribute('data-open-settings')) {
          ui.settingsOpen = true
          return this.render()
        }
        if (t.hasAttribute('data-close-settings')) {
          ui.settingsOpen = false
          return this.render()
        }
        if (t.dataset.pref) {
          if (t.disabled) return
          prefs[t.dataset.pref] = !prefs[t.dataset.pref]
          savePrefs()
          this.applyPrefs()
          return this.render()
        }
        if (t.dataset.foldFolder) {
          const f = D.folders.find((x) => x.name === t.dataset.foldFolder)
          f.open = !f.open
          return this.patchDisc(t.nextElementSibling, f.open)
        }
        if (t.dataset.foldWorktrees) {
          const f = D.folders.find((x) => x.name === t.dataset.foldWorktrees)
          f.worktrees.open = !f.worktrees.open
          t.setAttribute('aria-expanded', String(f.worktrees.open))
          t.querySelector('.ck-chev .ico').classList.toggle('is-open', f.worktrees.open)
          t.parentElement.nextElementSibling.dataset.open = String(f.worktrees.open)
          return
        }
        if (t.dataset.foldCheckout) {
          const [fn, ci] = t.dataset.foldCheckout.split(':')
          const c = D.folders.find((x) => x.name === fn).checkouts[+ci]
          if (!c.sessions.length) return
          c.folded = !c.folded
          return this.render()
        }
        if (t.dataset.session) {
          ui.selected = t.dataset.session
          const s = this.findSession(ui.selected)
          let tb = D.leftTabs.find((x) => x.id === s.id)
          if (!tb) D.leftTabs.push((tb = { id: s.id, title: s.title, dot: s.dot }))
          D.leftTabs.forEach((x) => (x.on = x === tb))
          ui.activeGroup = 'left'
          return this.render()
        }
        if (t.dataset.closeTab) {
          e.stopPropagation()
          for (const list of [D.leftTabs, D.rightTabs]) {
            const i = list.findIndex((x) => x.id === t.dataset.closeTab)
            if (i < 0) continue
            const wasOn = list[i].on
            list.splice(i, 1)
            if (wasOn && list.length) list[Math.min(i, list.length - 1)].on = true
          }
          return this.render()
        }
        if (t.dataset.tab) {
          const left = D.leftTabs.some((x) => x.id === t.dataset.tab)
          const list = left ? D.leftTabs : D.rightTabs
          list.forEach((x) => (x.on = x.id === t.dataset.tab))
          ui.activeGroup = left ? 'left' : 'right'
          if (left && this.findSession(t.dataset.tab)) ui.selected = t.dataset.tab
          return this.render()
        }
        if (t.hasAttribute('data-hide-sidebar')) {
          ui.sidebarHidden = true
          return this.render()
        }
        if (t.hasAttribute('data-show-sidebar')) {
          ui.sidebarHidden = false
          return this.render()
        }
        if (t.hasAttribute('data-toggle-needs-you')) {
          ui.needsYouOpen = !ui.needsYouOpen
          return this.render()
        }
        if (t.hasAttribute('data-collapse-all')) {
          /* the real cycle: 0 = fold worktrees, 1 = fold folders, 2 = open everything */
          ui.collapseLevel = (ui.collapseLevel + 1) % 3
          for (const f of D.folders) {
            if (ui.collapseLevel === 1) {
              for (const c of f.checkouts || []) c.folded = !c.main
              if (f.worktrees) f.worktrees.open = false
            }
            if (ui.collapseLevel === 2) f.open = false
            if (ui.collapseLevel === 0) {
              f.open = f.name === 'harnu'
              for (const c of f.checkouts || []) c.folded = !c.main
            }
          }
          return this.render()
        }
      }
      patchDisc(disc, open) {
        /* animate the folder disclosure in place, then re-render so counts update */
        disc.dataset.open = String(open)
        const head = disc.previousElementSibling
        const f = D.folders.find((x) => x.name === head.dataset.foldFolder)
        const slot = head.querySelector('.vslot')
        slot.querySelector('.cnt').textContent = open ? '' : f.count
        const chev = slot.querySelector('.chev')
        if (chev) chev.innerHTML = ico(open ? 'chevron-up' : 'chevron-down', 14, 1.6)
      }
    }
  )
})()
