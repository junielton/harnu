/* <mk-entry>: the ways into the Memory pane. All data is invented. */
;(() => {
  const state = new URLSearchParams(location.search).get('state') || 'dots'

  const strip = (open) => `
    <div class="tabstrip">
      <span class="stab">Add the search box ${icon('x')}</span>
      <span class="trigger">${icon('plus', 13)}</span>
      <span class="spacer"></span>
      <span class="trigger ${open ? 'open' : ''}" title="Views of this folder">${icon('dots', 13)}</span>
    </div>`

  const item = (glyph, label, attrs = '', on = false) =>
    `<button class="mi ${on ? 'on' : ''}" role="menuitem" ${attrs}>${icon(glyph, 13)}<span class="label">${label}</span></button>`

  const memory = item('memory', 'Project memory', 'data-goto="pane?state=first-day"', true)

  const views = {
    dots: () => `${strip(true)}
      <div class="menu dots" role="menu">
        ${item('board', 'Roadmap board')}${memory}${item('pr', 'PR stack')}${item('review', 'Review this branch')}
        ${item('walk', 'Walks')}${item('tree', 'Explorer')}<div class="sep"></div>
        ${item('edit', 'Open in editor')}${item('pr', 'Pull requests on GitHub')}
      </div>`,
    'folder-menu': () => `<div class="menu ctx" role="menu">
        ${item('plus', 'New session')}${item('edit', 'Open in editor')}${item('folder', 'Open folder')}${item('note', 'Rename…')}
        <div class="sep"></div>
        ${item('board', 'Roadmap board')}${memory}${item('note', 'All notes…')}${item('walk', 'Modes')}${item('folder', 'Subfolder')}
        <div class="sep"></div>
        ${item('pr', 'Worktree')}${item('review', 'Agent access')}${item('folder', 'Folder settings')}
        <div class="sep"></div>
        ${item('x', 'Hide')}
      </div>`,
    toast: () => `${strip(false)}
      <div class="toast" role="status">
        <div class="c">
          <span class="tt">Harnu keeps a memory of each project</span>
          <span class="td">What was decided and where you left off.</span>
          <button class="btn" data-goto="pane?state=first-day">Open memory</button>
        </div>
        <button class="ibtn" title="Dismiss" aria-label="Dismiss">${icon('x')}</button>
      </div>`,
    'needs-you': () => `${strip(false)}
      <div class="dock">
        <h3 class="eyebrow">Needs you 2</h3>
        <button class="nrow" data-goto="pane?state=review"><span class="a">1 memory proposal waits for you</span><span class="b">example-web</span></button>
        <button class="nrow" data-goto="pane?state=review"><span class="a">1 lesson for every project waits for you</span><span class="b">from example-web</span></button>
      </div>`
  }

  customElements.define(
    'mk-entry',
    class extends HTMLElement {
      connectedCallback() {
        this.innerHTML = `<div class="shell">${(views[state] || views.dots)()}</div>`
      }
    }
  )
})()
