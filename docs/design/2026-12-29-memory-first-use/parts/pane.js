/* <mk-pane>: the Memory pane in every state of this mockup. All data is invented. */
;(() => {
  const state = new URLSearchParams(location.search).get('state') || 'first-day'

  const header = (held = false) => `
    <header class="ph">
      ${icon('memory')}
      <span class="name">example-web</span>
      <button class="ibtn${held ? ' warn' : ''}" data-act="history" title="${held ? 'History: 2 pages disappeared' : 'History'}" aria-label="History"
        aria-pressed="${state.startsWith('history')}" data-goto="pane?state=history">${icon('history')}</button>
      <button class="ibtn" data-act="reload" title="Reload memory" aria-label="Reload memory">${icon('reload')}</button>
    </header>`

  const tabs = (on, count) => `
    <div class="tabs" role="tablist">
      ${['now', 'decisions', 'sessions', 'graph', 'review']
        .map((t) => {
          const n = t === 'review' && count ? ` <span class="n">${count}</span>` : ''
          const to =
            t === 'review'
              ? 'data-goto="pane?state=review"'
              : t === 'now'
                ? 'data-goto="pane?state=first-day"'
                : ''
          return `<button class="tab" role="tab" data-tab="${t}" aria-selected="${t === on}" ${to}>${t}${n}</button>`
        })
        .join('')}
    </div>`

  const handoff = `
    <div class="prose">
      <h4>Where we left off</h4>
      <p>Branch <code>feat/search-box</code>, 3 commits ahead of main.</p>
      <p>Next: show a message when the search finds nothing.</p>
      <p>Open question: should the search ignore accents?</p>
    </div>`

  const strip = (say) => `
    <div class="strip">
      <div class="say">${say}</div>
      <button class="btn" data-act="import">Import older sessions</button>
      <button class="ibtn" data-act="dismiss" title="Dismiss" aria-label="Dismiss">${icon('x')}</button>
    </div>`

  const inj = (say, action) => `
    <div class="inj"><span class="say">${say}</span>${
      action
        ? `<button class="link" data-act="turn-on" data-goto="pane?state=first-day">${action}</button>`
        : ''
    }</div>`

  const sweepOn = (say, age) => `
    <div class="status">
      <span class="say">${say}</span>
      <span class="tail">${age ? `<span>${age}</span>` : ''}<button class="link" data-goto="pane?state=review-off">Turn off</button></span>
    </div>`

  const sweepOff = `
    <div class="status">
      <span class="say">Off for this project. Harnu can read past sessions and propose decisions and rules.</span>
      <span class="tail"><button class="btn" data-act="consolidation-on" data-goto="pane?state=review">Turn on…</button></span>
    </div>`

  const globalRow = `
    <li class="row" data-row="global">
      <div class="head wrap"><span class="title">Check the lock file after a rebase</span><span class="chip">Gotcha</span></div>
      <p class="fact">Every project · from example-web · saves as global/gotchas/check-the-lock-file</p>
      <p class="text">A rebase can keep the old lock file. Install again and read the diff of the lock file before you push.</p>
      <div class="acts"><button class="rb accent">Accept</button><button class="rb danger">Reject</button></div>
    </li>`

  const localRow = `
    <li class="row" data-row="local">
      <div class="head">${icon('chevron')}<span class="title">Run the type check before a commit</span><span class="chip">Rule</span></div>
      <div class="in">
        <p class="fact">This project</p>
        <p class="why">A rule always waits: it changes what later sessions do. Accept writes the page.</p>
        <div class="acts"><button class="rb accent">Accept</button><button class="rb">Edit</button><button class="rb danger">Reject</button></div>
      </div>
    </li>`

  const findings = `
    <button class="fold look" aria-expanded="true">${icon('chevron')}<span>3 entries need a look</span></button>
    <ul>
      <li class="row" data-row="clash">
        <div class="head"><span class="title">Two decisions may disagree</span><span class="chip warn">Conflict</span></div>
        <p class="fact">Older: <button class="link">Dates are stored in local time</button></p>
        <p class="fact">Newer: <button class="link">Dates are stored in UTC</button></p>
        <div class="acts"><button class="rb">Open</button><button class="rb" title="Sessions stop seeing this flag too">Dismiss</button></div>
      </li>
      <li class="row" data-row="stale">
        <div class="head"><span class="title">A named file is gone</span><span class="chip warn">Code gone</span></div>
        <p class="fact"><button class="link">Search reads the old list</button> · src/search/old-list.ts</p>
        <div class="acts"><button class="rb">Open</button><button class="rb" title="Sessions stop seeing this flag too">Dismiss</button></div>
      </li>
    </ul>
    <p class="hint">To fix one, ask a session.</p>`

  const noFindings = `<p class="hint none">No entry needs a look.</p>`

  const folds = `
    <div style="margin-top: 8px">
      <button class="fold" aria-expanded="false">${icon('chevron')}<span>Applied here</span><span class="count">6</span></button>
      <button class="fold" aria-expanded="false">${icon('chevron')}<span>Shared with every project</span><span class="count">4</span></button>
    </div>`

  const ver = (time, page, change) => `
    <li class="ver">
      <span class="t">${time}</span>
      <span class="p"><button class="f" title="Show only ${page}">${page}</button><span class="c">${change}</span></span>
      <button class="rb" data-act="restore">Restore previous</button>
    </li>`

  const list = `
    <h3 class="eyebrow">Today</h3>
    <ul>${ver('09:41', 'hot.md', 'changed')}</ul>
    <h3 class="eyebrow">Yesterday</h3>
    <ul>${ver('18:02', 'decisions.md', 'changed')}${ver('18:02', 'pages/gotcha-search-reads-the-old-list.md', 'removed')}${ver('11:15', 'decisions.md', 'changed')}</ul>`

  const historyFoot = `
    <div class="strip">
      <div class="say"></div>
      <div class="foot-acts">
        <button class="btn">Save backup…</button>
        <button class="btn">Restore from backup…</button>
        <button class="btn">Clear history…</button>
      </div>
    </div>`

  const history = (body, held = false) =>
    header(held) +
    tabs('', 0) +
    `<div class="body">
      <button class="back" data-goto="pane?state=first-day">${icon('back')}Back</button>
      <div class="htop">
        <h2 class="h">History</h2>
        <span class="seg"><button aria-pressed="true">This project</button><button aria-pressed="false">Global</button></span>
      </div>
      ${body}
    </div>`

  const views = {
    'first-day': () =>
      header() +
      tabs('now', 0) +
      `<div class="body">${inj('Not injected yet')}${handoff}</div>` +
      strip('Older sessions may not be in memory.'),
    'now-off': () =>
      header() +
      tabs('now', 0) +
      `<div class="body">${inj('New sessions are not given this note in this folder.', 'Turn on')}${handoff}</div>`,
    review: () =>
      header() +
      tabs('review', 5) +
      `<div class="body">
        ${sweepOn('Read session a1b2c3d4: 2 proposed, 1 written, 1 waiting for you', 'Oldest: 1 day')}
        <h3 class="eyebrow">Waiting for you</h3>
        <ul>${localRow}${globalRow}</ul>
        ${findings}
        ${folds}
      </div>`,
    'review-off': () =>
      header() +
      tabs('review', 1) +
      `<div class="body">${sweepOff}<h3 class="eyebrow">Waiting for you</h3><ul>${globalRow}</ul>${noFindings}${folds}</div>`,
    'review-empty': () =>
      header() +
      tabs('review', 0) +
      `<div class="body">${sweepOn('Nothing new to read', '')}<p class="quiet">Nothing waits for you.</p>${noFindings}${folds}</div>`,
    held: () =>
      header(true) +
      tabs('now', 0) +
      `<div class="body">${inj('Not injected yet')}${handoff}</div>`,
    history: () => history(`<p class="sub">Last saved today at 09:41.</p>${list}`) + historyFoot,
    'history-held': () =>
      history(
        `<div class="status held">
          <span class="say">2 pages disappeared. They are kept here.</span>
          <span class="tail"><button class="rb accent">Restore memory</button><button class="rb">Accept removal</button></span>
        </div>${list}`,
        true
      ) + historyFoot.replace('>Clear history…', ' aria-disabled="true">Clear history…'),
    'history-off': () =>
      history(`<p class="quiet">History is off: git is not installed on this computer.</p>`),
    'empty-off': () =>
      header() +
      tabs('now', 0) +
      `<div class="body"><div class="empty">
        <div class="a">No project memory yet</div>
        <div class="b">Session digests are off for this folder, so nothing is being written.</div>
        <button class="btn primary" data-act="turn-on" data-goto="pane?state=first-day">Turn on</button>
      </div></div>`,
    'empty-restore': () =>
      header() +
      tabs('now', 0) +
      `<div class="body"><div class="empty">
        <div class="a">No project memory yet</div>
        <div class="b">The history holds 42 pages, last saved yesterday at 18:02.</div>
        <button class="btn primary" data-act="restore-all" data-goto="pane?state=first-day">Restore memory</button>
        <button class="btn" data-act="restore-file">Restore from backup…</button>
      </div></div>`
  }

  customElements.define(
    'mk-pane',
    class extends HTMLElement {
      connectedCallback() {
        this.innerHTML = `<div class="pane">${(views[state] || views['first-day'])()}</div>`
      }
    }
  )
})()
