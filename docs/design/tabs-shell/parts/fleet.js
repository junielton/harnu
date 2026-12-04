/* <mk-fleet level="quiet|one|busy|failed" [all] [oldest] [hide="working"] [filter]> — the Fleet panel over the
 * footer. Urgent sessions are cards with their question; the rest are one line each, folded after four.
 * Order and filter are the ones the Fleet rail had: creation order inside each state, one switch per state. */
const answers = { a1: ['Allow', 'Deny'], s6: ['Keep it', 'Hide it'] }
const filterStates = [['needs', 'Needs input'], ['errored', 'Errored'], ['stuck', 'Stuck'], ['working', 'Working'], ['done', 'Done']]
define('mk-fleet', (el) => {
  const has = (name) => el.hasAttribute(name)
  const every = fleetAt(el.getAttribute('level') || 'quiet')
  const hidden = (el.getAttribute('hide') || '').split(' ').filter(Boolean)
  const urgentState = (s) => s.status === 'needs' || s.status === 'errored'
  const ordered = has('oldest') ? fleetStates.flatMap(([st]) => every.filter((s) => s.status === st).reverse()) : every
  const at = ordered.filter((s) => !hidden.includes(s.status))
  const missed = every.filter((s) => urgentState(s) && hidden.includes(s.status)).length
  const pick = gotoOf(el, 'pick')
  const urgent = at.filter(urgentState)
  const rest = at.filter((s) => !urgentState(s))
  const shown = has('all') ? rest : rest.slice(0, 4)
  const left = rest.slice(4)
  const more = [['working', 'more working'], ['done', 'done']].map(([st, word]) => [left.filter((s) => s.status === st).length, word]).filter(([n]) => n).map((x) => x.join(' ')).join(' · ')
  const order = has('oldest') ? btn('oldest', 'Oldest first — click for newest first', gotoOf(el, 'order')) : btn('newest', 'Newest first — click for oldest first', gotoOf(el, 'order'))
  const filterBtn = btn('filter', 'Filter states', `${gotoOf(el, 'filter')} aria-expanded="${has('filter')}"`, `fp-fb${has('filter') ? ' on' : ''}${hidden.length ? ' active' : ''}`)
  el.innerHTML = `<section class="fp" aria-label="Fleet" data-dsqa-part="fleet-panel">
    <header class="fp-h">${icon('fleet', 12)}<b>Fleet</b><span class="sp"></span>${order}${filterBtn}${btn('x', 'Close', gotoOf(el, 'close'))}</header>
    ${missed ? `<button type="button" class="fp-miss" ${gotoOf(el, 'show-all')} data-dsqa-part="fleet-hidden">${icon('warning', 12)}<span class="sp">${missed} hidden by the filter</span><u>Show all</u></button>` : ''}
    <div class="fp-b">${urgent.map((s) => `<div class="fcard ${s.status}" data-dsqa-part="fleet-card"><button type="button" class="fcard-go" title="Open the session" ${pick}>
      <span class="fcard-h">${mark(s)}<span class="truncate fcard-t">${s.title}</span><span class="fr-a">${s.since}</span></span>
      <span class="mono fcard-l">${s.line.split(' ').map((w) => `<span>${w}</span>`).join(' ')}</span><span class="truncate fcard-f">${s.folder}</span></button>
      ${answers[s.id] ? `<span class="ans">${answers[s.id].map((a, i) => `<button type="button" class="act${i ? '' : ' primary'}" ${pick}>${a}</button>`).join('')}</span>` : ''}</div>`).join('')}
      <div class="fp-w">${shown.map((s) => `<button type="button" class="hud-r" title="${s.folder}: ${s.line}" ${pick}>${mark(s)}<span class="truncate">${s.title}</span><span class="fr-a">${s.since}</span></button>`).join('')}
      ${left.length ? `<button type="button" class="fp-more" aria-expanded="${has('all')}" ${gotoOf(el, 'more')}>${has('all') ? 'Show less' : more}</button>` : ''}</div></div></section>
    ${has('filter') ? `<div class="fp-pop" role="dialog" aria-label="Filter states" data-dsqa-part="fleet-filter"><div class="fp-ph"><span class="sp">Filter states</span>${hidden.length ? `<button type="button" class="fp-all" ${gotoOf(el, 'show-all')}>Show all</button>` : ''}</div>
      ${filterStates.map(([st, label]) => `<div class="fp-fr">${st === 'done' ? icon('done', 11) : `<span class="dot ${st}"></span>`}<span class="sp">${label}</span><span class="fp-n">${every.filter((s) => s.status === st).length}</span><button type="button" class="tgl${hidden.includes(st) ? '' : ' on'}" role="switch" aria-checked="${!hidden.includes(st)}" title="Show or hide ${label} cards" aria-label="Show or hide ${label} cards" ${gotoOf(el, 'toggle-' + st)}><i></i></button></div>`).join('')}</div>` : ''}`
})
