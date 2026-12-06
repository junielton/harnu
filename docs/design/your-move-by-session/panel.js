/* panel.js: sample data, the Return here panel (variation A) and Settings, Your move. Shared by both screens. */
// Invented sample data. 79 cards over 27 sessions: 14, 14, 9, 7, 6, 4, 2, 2, 2, 2 and seventeen with one.
// Age is in minutes. src: judge | mission | approval (mission and approval cards survive "Start fresh").
const H = 60,
  D = 1440
const d = (ask, age, options, x = {}) => ({ kind: 'decide', ask, age, options, ...x })
const g = (ask, age, x = {}) => ({ kind: 'go_no_go', ask, age, ...x })
const p = (ask, age, x = {}) => ({ kind: 'provide', ask, age, ...x })
const o = (ask, age, x = {}) => ({ kind: 'do', ask, age, ...x })
const c = (ask, age, x = {}) => ({ kind: 'check', ask, age, ...x })
const SESSIONS = [
  [
    'Webhook retry policy',
    'api-gateway',
    [
      d(
        'Pick where failed webhooks are stored while they wait for a retry: Redis or Postgres',
        8 * D + 98,
        ['Redis', 'Postgres'],
        {
          context:
            'Redis is already in the stack and expires keys by itself. Postgres survives a restart and can be queried by support, but needs a cleanup job.',
          blocks: 'the retry worker'
        }
      ),
      p('Provide the sandbox signing secret for the payments provider', 8 * D + 40, {
        context:
          'The staging tests fail at signature check without it. Put it in the .env.staging file, not here.',
        blocks: 'the staging tests'
      }),
      g('Merge the retry worker (PR 412) into main?', 7 * D + 1200, {
        context: 'All checks pass. One reviewer approved.',
        blocks: 'the canary deploy'
      }),
      d('Choose the maximum number of attempts before a webhook is dropped', 7 * D + 300, [
        '5 attempts',
        '8 attempts',
        '12 attempts'
      ]),
      c('Check that the dashboard shows retries per endpoint', 6 * D + 700),
      o('Turn on the retry_queue flag in staging', 6 * D + 200, { link: 1 }),
      d('Decide if a 410 response disables the endpoint', 5 * D + 900, [
        'Disable it',
        'Keep retrying'
      ]),
      g('Delete the old cron job that resent webhooks every hour?', 5 * D + 100),
      c('Check the alert text sent to the on-call channel', 4 * D + 400),
      d('Pick the backoff: fixed 5 minutes or exponential', 3 * D + 800, ['Exponential', 'Fixed']),
      o('Rotate the staging webhook token after the test run', 3 * D + 60),
      g('Backfill the 1,204 webhooks that failed last month?', 2 * D + 500),
      c('Check the runbook page for the retry worker', 1 * D + 300),
      g('Deploy the retry worker to 5% of traffic?', 9 * H)
    ]
  ],
  [
    'Checkout tax rounding',
    'example-web',
    [
      d('Round tax per line or on the order total', 7 * D + 1300, ['Per line', 'On the total'], {
        context:
          'The old checkout rounds on the total. Per line matches the invoice, but 3 of 200 sampled orders differ by one cent.',
        blocks: 'PROJ-231'
      }),
      c('Check the three sample orders that differ by one cent', 7 * D + 900),
      p('Provide the tax table used by finance for 2026', 7 * D + 100),
      d('Pick what the receipt shows when tax is zero', 6 * D + 900, [
        'Hide the line',
        'Show 0.00'
      ]),
      g('Remove the old rounding helper from the cart page?', 6 * D + 300),
      c('Check the cart total in the pt-BR locale', 5 * D + 1000),
      o('Ask finance to confirm the rounding rule in writing', 5 * D + 200),
      d('Choose the currency precision for JPY and KRW', 4 * D + 900, ['0 decimals', '2 decimals']),
      g('Merge the tax fixtures (PR 398)?', 4 * D + 100),
      c('Check the refund flow with a partial quantity', 3 * D + 500),
      d('Keep the feature flag after launch or delete it', 2 * D + 1000, ['Delete it', 'Keep it']),
      o('Run the migration on the staging database', 2 * D + 100, { link: 1 }),
      g('Turn on the new rounding for internal accounts?', 1 * D + 100),
      c('Check the order email after the change', 7 * H)
    ]
  ],
  [
    'ProjectAlpha search relevance',
    'portal',
    [
      d('Choose the default sort for an empty query', 6 * D + 800, ['Newest', 'Most viewed']),
      c('Check the top 20 queries against the old ranking', 6 * D + 100),
      g('Reindex the staging catalogue now?', 5 * D + 700),
      d('Boost exact title matches by 2x or 4x', 4 * D + 1100, ['2x', '4x']),
      p('Provide the synonym list from the content team', 4 * D + 300),
      o('Approve the new index size in the console', 3 * D + 900, { link: 1 }),
      c('Check accents: "san jose" must match "san josé"', 2 * D + 700),
      g('Drop the unused tags field from the index?', 1 * D + 600),
      d('Pick how many results a page shows', 11 * H, ['20', '50'])
    ]
  ],
  [
    'Rate limiter per tenant',
    'api-gateway',
    [
      d('Pick the limiter window: sliding or fixed', 5 * D + 1200, ['Sliding', 'Fixed']),
      g('Apply the limiter to internal tenants too?', 5 * D + 400),
      c('Check the 429 response body with the mobile team', 4 * D + 600),
      d('Choose the default limit for new tenants', 3 * D + 1000, [
        '600 per minute',
        '1,200 per minute'
      ]),
      o('Add the limiter dashboard to the on-call folder', 2 * D + 800),
      g('Merge the limiter middleware (PR 405)?', 1 * D + 900),
      c('Check the p99 latency after the deploy', 13 * H)
    ]
  ],
  [
    'Portal login with passkeys',
    'portal',
    [
      d('Ask for a passkey at sign-in or after it', 4 * D + 1100, ['After sign-in', 'At sign-in']),
      c('Check the passkey prompt on Firefox', 4 * D + 100),
      p('Provide a test account with two devices', 3 * D + 700),
      g('Keep the SMS code as a fallback?', 2 * D + 900),
      d('Pick the name shown for a synced passkey', 1 * D + 700, ['Device name', 'Provider name']),
      c('Check the copy of the recovery email', 15 * H)
    ]
  ],
  [
    'Nightly export job',
    'web-api',
    [
      g('Delete exports older than 90 days from the bucket?', 4 * D + 60, {
        src: 'approval',
        context: 'The job wants to delete 312 files, 41 GB.'
      }),
      d('Pick the export format for large accounts', 3 * D + 400, ['Parquet', 'CSV']),
      c('Check the row count of the first Parquet export', 2 * D + 300),
      o('Give the job role read access to the bucket', 20 * H)
    ]
  ],
  [
    'Release 2.4 checklist',
    'example-web',
    [
      g('Release 2.4 is ready to close: review the 6 settled criteria', 3 * D + 1000, {
        src: 'mission',
        context: 'Every step is done. One caveat was accepted on Monday.'
      }),
      c('Check the release notes before they go out', 1 * D + 200)
    ]
  ],
  [
    'Image pipeline memory use',
    'web-api',
    [
      d('Cap image workers at 2 or 4 per machine', 3 * D + 200, ['2 workers', '4 workers']),
      g('Reject uploads over 40 megapixels?', 18 * H)
    ]
  ],
  [
    'Acme onboarding emails',
    'portal',
    [
      c('Check the second onboarding email in dark mode', 2 * D + 1100),
      d('Send the third email on day 5 or day 7', 22 * H, ['Day 5', 'Day 7'])
    ]
  ],
  [
    'Flaky date picker tests',
    'example-web',
    [
      g('Skip the two flaky date picker tests until Friday?', 2 * D + 600),
      d('Freeze the clock in tests or fix the time zone', 10 * H, [
        'Freeze the clock',
        'Fix the time zone'
      ])
    ]
  ],
  [
    'Audit log retention',
    'api-gateway',
    [
      d('Keep audit logs for 1 year or 2 years', 2 * D + 480, ['1 year', '2 years'], {
        context: 'Two years costs about 3 times more storage. The current contract asks for one.',
        blocks: 'the retention job'
      })
    ]
  ],
  ['Menu keyboard navigation', 'portal', [c('Check the menu with a screen reader', 2 * D + 120)]],
  [
    'Upgrade to Node 24',
    'web-api',
    [g('Upgrade the production image to Node 24?', 1 * D + 1300, { src: 'approval' })]
  ],
  [
    'Invoice PDF layout',
    'example-web',
    [c('Check the invoice with 40 lines: the total moves to page 2', 1 * D + 1100)]
  ],
  [
    'Search box debounce',
    'portal',
    [d('Wait 150 ms or 300 ms before searching', 1 * D + 980, ['150 ms', '300 ms'])]
  ],
  [
    'ProjectAlpha data import',
    'web-api',
    [p('Provide the March file: the link in the ticket expired', 1 * D + 760)]
  ],
  [
    'Remove legacy CSS bundle',
    'example-web',
    [g('Delete legacy.css? Two old pages still load it', 1 * D + 560)]
  ],
  [
    'Session timeout copy',
    'portal',
    [d('Say "Signed out" or "Session ended"', 1 * D + 420, ['Signed out', 'Session ended'])]
  ],
  [
    'Queue metrics dashboard',
    'api-gateway',
    [o('Grant the dashboard access to the metrics project', 1 * D + 240, { link: 1 })]
  ],
  ['API docs examples', 'api-gateway', [c('Check the curl example for pagination', 1 * D + 40)]],
  [
    'Cart badge count',
    'example-web',
    [d('Count items or units in the cart badge', 21 * H, ['Items', 'Units'])]
  ],
  [
    'Migration plan for PROJ-231',
    'web-api',
    [g('The migration plan is ready: approve it?', 16 * H, { src: 'mission' })]
  ],
  ['Error page illustrations', 'portal', [c('Check the 404 page on a phone', 12 * H)]],
  [
    'Retry on 502 from upstream',
    'api-gateway',
    [d('Retry once or twice on a 502', 8 * H + 20, ['Once', 'Twice'])]
  ],
  ['Coupon field validation', 'example-web', [g('Accept coupons in lower case?', 5 * H + 12)]],
  [
    'Contrast fixes in settings',
    'portal',
    [c('Check the new grey on the settings page', 2 * H + 4)]
  ],
  [
    'Type errors after the upgrade',
    'web-api',
    [d('Fix the 12 type errors now or in a second PR', 24, ['Now', 'Second PR'])]
  ]
].map(([name, folder, cards], i) => ({
  id: 's' + i,
  name,
  folder,
  cards: cards.map((k, j) => ({ id: `s${i}c${j}`, src: 'judge', ...k }))
}))

const IC = {
  right: '<path d="m9 18 6-6-6-6"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  branch:
    '<path d="M6 3v12M18 9a9 9 0 0 1-9 9"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/>',
  settings: '<path d="M4 6h16M4 12h16M4 18h16"/>'
}
const ic = (n, s = 12, cls = '') =>
  `<svg class="ic ${cls}" width="${s}" height="${s}" viewBox="0 0 24 24" aria-hidden="true">${IC[n]}</svg>`
/** A 12px chevron cropped to its ink, so it ends on the same x as the digits it replaces. */
const lic = (n, cls) =>
  `<svg class="ic ${cls}" width="9.5" height="12" viewBox="0 0 19 24" aria-hidden="true">${IC[n]}</svg>`
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
const pad = (n) => String(n).padStart(2, '0')
/** Row age: the largest unit only. The full clock stays in the tooltip. */
const age = (m) => (m >= D ? `${Math.floor(m / D)}d` : m >= H ? `${Math.floor(m / H)}h` : `${m}m`)
/** formatClock() of your-move-view.ts, from minutes. */
const clock = (m) =>
  m >= D
    ? `${Math.floor(m / D)}d ${pad(Math.floor((m % D) / H))}h ${pad(m % H)}m`
    : m >= H
      ? `${Math.floor(m / H)}h ${pad(m % H)}m`
      : `${pad(m)}m`
const KIND = {
  decide: 'Decide',
  go_no_go: 'Go / no-go',
  provide: 'Provide',
  do: 'Do',
  check: 'Check'
}
const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`

function buttonsFor(c) {
  if (c.src === 'mission') return ['Open session', 'Open mission']
  if (c.src === 'approval') return ['Open session']
  const b = {
    decide: (c.options || []).map((t, i) => (i ? t : '*' + t)),
    go_no_go: ['Go', 'No-go'],
    provide: [],
    do: [...(c.link ? ['Open link'] : []), 'Done'],
    check: ['Looks right', "Something's wrong"]
  }[c.kind]
  return [...b, 'Open session']
}
const NAV = ['Open session', 'Open mission', 'Open link', "Something's wrong"]

function bodyHtml(c) {
  const meta = [KIND[c.kind], c.blocks && `Blocks: ${c.blocks}`].filter(Boolean).join(' · ')
  return `${c.context ? `<p class="cx">${esc(c.context)}</p>` : ''}<p class="mt">${esc(meta)}</p>
  <div class="bt">${buttonsFor(c)
    .map((t) => {
      const r = t[0] === '*'
      t = r ? t.slice(1) : t
      return `<button type="button" data-act="${esc(t)}" class="${r ? 'rec' : ''}">${esc(t)}${r ? '<span class="rc"> · Recommended</span>' : ''}</button>`
    })
    .join('')}</div>
  <div class="ex"><button type="button" data-exit="Not for me">Not for me</button><button type="button" data-exit="Already handled">Already handled</button></div>`
}

/** One sidebar frame: the dock's Return here section in variation A and, when `full`, the rest of the column. */
class Panel {
  constructor(host, { sessions = SESSIONS, full = false, width, theme, setup, held = false } = {}) {
    Object.assign(this, { host, held })
    this.sessions = sessions.map((s) => ({ ...s, cards: s.cards.map((c) => ({ ...c })) }))
    this.open = new Set()
    this.cards = new Set()
    this.done = new Map()
    this.inside = false
    host.className = `sb vA ${full ? 'full' : ''} ${theme ? 'th-' + theme : ''}`
    if (width) host.style.setProperty('--w', width + 'px')
    host.innerHTML = `${full ? TREE : ''}
      ${full ? `<section class="dk"><button type="button" class="dk-head" aria-expanded="false"><span>Needs you</span><b>1</b><span class="ag">11m</span>${ic('right')}</button></section>` : ''}
      <section class="dk ret"><button type="button" class="dk-head" aria-expanded="true"><span>Return here</span><b></b><span class="ag"></span>${ic('right')}</button>
      <div class="ym scrollable"></div></section>
      ${full ? `<div class="add"><span>${ic('plus', 14)}Add folder</span></div>` : ''}`
    this.head = host.querySelector('.ret .dk-head')
    this.ym = host.querySelector('.ym')
    this.ret = host.querySelector('.ret')
    this.head.onclick = () => {
      const o = this.head.getAttribute('aria-expanded') !== 'true'
      this.head.setAttribute('aria-expanded', o)
      this.ym.hidden = !o
      this.ym.style.display = o ? '' : 'none'
    }
    this.ym.addEventListener('click', (e) => this.click(e))
    this.ym.addEventListener('keydown', (e) => this.key(e))
    this.ym.addEventListener('focusin', (e) => {
      const r = e.target.closest('.l1,.row')
      if (r) this.rove(r)
    })
    this.ret.addEventListener('pointerenter', () => {
      this.inside = true
      this.held = false
      clearTimeout(this.t)
    })
    this.ret.addEventListener('pointerleave', () => {
      this.inside = false
      this.settle()
    })
    this.ret.addEventListener('focusout', () => setTimeout(() => this.settle(), 0))
    if (this.sessions.length === 1) this.open.add(this.sessions[0].id)
    this.render()
    setup && setup(this)
    const g = this.ym.offsetWidth - this.ym.clientWidth
    this.ym.style.setProperty('--gut', g + 'px')
  }
  left(s) {
    return s.cards.filter((c) => !this.done.has(c.id))
  }
  counts() {
    const live = this.sessions.filter((s) => this.left(s).length)
    const cards = live.reduce((n, s) => n + this.left(s).length, 0)
    const b = this.head.querySelector('b')
    b.textContent = live.length
    const oldest = Math.max(0, ...live.flatMap((s) => this.left(s).map((c) => c.age)))
    this.head.querySelector('.ag').textContent = clock(oldest)
    this.head.title = `${pl(live.length, 'session')}, ${pl(cards, 'card')} waiting. Oldest: ${clock(oldest)}`
    this.ret.style.display = this.sessions.length ? '' : 'none'
  }
  // ---- html
  /** A dealt-with card keeps its height and says what happened. Nothing reopens it (spec NG-3). */
  bodyFor(c) {
    const r = this.done.get(c.id)
    if (!r) return `<div class="body" data-body="${c.id}">${bodyHtml(c)}</div>`
    const meta = [KIND[c.kind], c.blocks && `Blocks: ${c.blocks}`].filter(Boolean).join(' · ')
    return `<div class="body done" data-body="${c.id}" style="height:${r.h}px">${c.context ? `<p class="cx">${esc(c.context)}</p>` : ''}<p class="mt">${esc(meta)}</p>
      <div class="bt"><span class="rcpt" role="status">${ic('check')}<span>${esc(r.text)}</span></span></div><div class="ex"></div></div>`
  }
  sesHtml(s) {
    const open = this.open.has(s.id),
      first = s.cards[0],
      n = this.left(s).length,
      rest = s.cards.slice(1)
    const cnt = n > 1 ? n : '',
      tip = `${s.name} · ${s.folder}\n${pl(n, 'card')} waiting, oldest ${clock(first.age)}`
    return `<div class="ses ${open ? 'open' : ''}" data-s="${s.id}">
      <button type="button" class="l1" tabindex="-1" aria-expanded="${open}" title="${esc(tip)}" aria-label="${esc(`${s.name}, ${s.folder}, ${pl(n, 'card')} waiting, oldest ${clock(first.age)}. ${first.ask}`)}">
        <span class="tx"><span class="nm tr">${esc(s.name)}</span><span class="fo tr">${esc(s.folder)}</span>
        <span class="lane"><span class="t">${age(first.age)}</span>${lic('down', 'dn')}${lic('up', 'up')}</span></span></button>
      <div class="ask1 ${this.done.has(first.id) ? 'done' : ''}"><span class="q" ${open ? '' : `title="${esc(first.ask)}"`}>${esc(first.ask)}</span><span class="cnt">${cnt}</span></div>
      ${open ? this.bodyFor(first) : ''}
      ${open && rest.length ? `<div class="rest">${rest.map((c) => this.rowHtml(c)).join('')}</div>` : ''}</div>`
  }
  rowHtml(c) {
    const o = this.cards.has(c.id)
    return `<div class="card" data-c="${c.id}"><button type="button" class="row ${this.done.has(c.id) ? 'done' : ''}" tabindex="-1" aria-expanded="${o}" title="${esc(o ? 'Waiting ' + clock(c.age) : c.ask + '\nWaiting ' + clock(c.age))}"><span class="q">${esc(c.ask)}</span><span class="lane"><span class="t">${age(c.age)}</span></span></button>${o ? this.bodyFor(c) : ''}</div>`
  }
  render() {
    this.counts()
    this.ym.innerHTML = this.sessions.map((s) => this.sesHtml(s)).join('')
    const r = this.rows()
    ;(r.find((x) => this.keyOf(x) === this.cur) || r[0])?.setAttribute('tabindex', '0')
  }
  // ---- behaviour
  keyOf(el) {
    return el.closest('[data-c]')?.dataset.c || el.closest('[data-s]')?.dataset.s
  }
  rows() {
    return [...this.ym.querySelectorAll('.l1,.row')]
  }
  rove(el) {
    this.cur = this.keyOf(el)
    this.rows().forEach((r) => r.setAttribute('tabindex', r === el ? '0' : '-1'))
  }
  find(k) {
    return (
      this.ym.querySelector(`[data-c="${k}"] .row`) || this.ym.querySelector(`[data-s="${k}"] .l1`)
    )
  }
  /** Re-render while the row `k` keeps its y to the pixel. */
  keep(k, fn, focus) {
    const el = this.find(k),
      y = el?.getBoundingClientRect().top
    fn()
    this.render()
    const n = this.find(k)
    if (n && y !== undefined) this.ym.scrollTop += n.getBoundingClientRect().top - y
    if (focus && n) n.focus({ preventScroll: true })
  }
  toggle(k) {
    const set = k.includes('c') ? this.cards : this.open
    this.keep(k, () => (set.has(k) ? set.delete(k) : set.add(k)), true)
    if (set.has(k)) this.reveal(k)
  }
  /** Only for the keyboard: a mouse click never scrolls the row it hit. */
  reveal(k) {
    if (!this.kb) return
    const el = this.find(k),
      b = (el.closest('.card') || el.closest('.ses')).getBoundingClientRect(),
      v = this.ym.getBoundingClientRect()
    const over = Math.min(b.bottom - v.bottom, el.getBoundingClientRect().top - v.top)
    if (over > 0) this.ym.scrollTop += over
  }
  click(e) {
    this.kb = e.detail === 0
    const t = e.target
    const act = t.closest('[data-act]'),
      ex = t.closest('[data-exit]')
    if (act) {
      if (!NAV.includes(act.dataset.act))
        this.finish(t.closest('[data-body]'), `Sent: ${act.dataset.act}`)
      return
    }
    if (ex) return this.finish(t.closest('[data-body]'), ex.dataset.exit)
    const row = t.closest('.l1,.row')
    if (row) this.toggle(this.keyOf(row))
  }
  /** A card is dealt with: numbers change at once, the card keeps its height, nothing moves. */
  finish(body, text) {
    const id = body.dataset.body,
      h = body.offsetHeight
    const hadFocus = body.contains(document.activeElement)
    this.done.set(id, { text, h })
    const top = this.ym.scrollTop
    this.render()
    this.ym.scrollTop = top
    if (hadFocus) {
      const n = this.nextAfter(id)
      n?.focus({ preventScroll: !this.kb })
    }
  }
  nextAfter(id) {
    const s = this.sessions.find((x) => x.cards.some((c) => c.id === id)),
      i = s.cards.findIndex((c) => c.id === id)
    const n = s.cards
      .slice(i + 1)
      .concat(s.cards.slice(1, i))
      .find((c) => !this.done.has(c.id))
    if (n) return this.find(n.id)
    const j = this.sessions.indexOf(s)
    const ns = this.sessions
      .slice(j + 1)
      .concat(this.sessions.slice(0, j).reverse())
      .find((x) => this.left(x).length)
    return ns ? this.find(ns.id) : this.head
  }
  purge() {
    for (const s of this.sessions) s.cards = this.left(s)
    for (const s of this.sessions) if (!s.cards.length) this.open.delete(s.id)
    this.sessions = this.sessions.filter((s) => s.cards.length)
    this.done.clear()
  }
  /** Pointer and focus are both out: the dealt-with cards leave together, and what stays does not move. */
  settle() {
    clearTimeout(this.t)
    this.t = setTimeout(() => {
      if (this.inside || this.held || !this.done.size) return
      const kbIn =
        this.ret.contains(document.activeElement) &&
        document.activeElement.matches(':focus-visible')
      if (kbIn) return
      const top = this.ym.getBoundingClientRect().top
      const keep = this.rows().find(
        (r) => r.getBoundingClientRect().top >= top && !this.gone(this.keyOf(r))
      )
      const k = keep && this.keyOf(keep)
      k ? this.keep(k, () => this.purge()) : (this.purge(), this.render())
    }, 200)
  }
  gone(k) {
    if (k.includes('c')) return this.done.has(k)
    const s = this.sessions.find((x) => x.id === k)
    return !this.left(s).length
  }
  key(e) {
    const r = this.rows(),
      on = e.target.closest('.l1,.row'),
      i = r.indexOf(on),
      go = (el) => {
        el?.focus()
        e.preventDefault()
      }
    this.kb = true
    if (e.key === 'ArrowDown' && on) return go(r[i + 1])
    if (e.key === 'ArrowUp' && on) return go(r[i - 1])
    if (e.key === 'Home' && on) return go(r[0])
    if (e.key === 'End' && on) return go(r[r.length - 1])
    const isOpen = on?.getAttribute('aria-expanded') === 'true'
    if (e.key === 'ArrowRight' && on) {
      e.preventDefault()
      return isOpen
        ? (on.closest('.card') || on.closest('.ses')).querySelector('.bt button')?.focus()
        : this.toggle(this.keyOf(on))
    }
    if (e.key === 'ArrowLeft' || e.key === 'Escape') {
      e.preventDefault()
      if (!on) return this.find(this.keyOf(e.target))?.focus()
      if (isOpen) return this.toggle(this.keyOf(on))
      const s = on.closest('.ses')
      if (on.matches('.row')) s.querySelector('.l1').focus()
    }
  }
}

const TREE = `<div class="tbar">${ic('search', 14)}${ic('settings', 14)}</div><div class="tree" aria-hidden="true">
<div class="f"><i class="r"></i><span>example-web</span><span class="v">2</span></div><div class="co">${ic('home', 13)}<span>main</span></div>
<div class="s"><span class="b"><i class="w"></i></span><span class="tr">Checkout tax rounding</span></div><div class="s"><span class="b"><i></i></span><span class="tr">Release 2.4 checklist</span></div>
<div class="co">${ic('branch', 13)}<span class="tr">PROJ-231-tax-per-line</span></div><div class="s"><span class="b"><i class="n"></i></span><span class="tr">Cart badge count</span></div>
<div class="f"><i class="r"></i><span>api-gateway</span><span class="v">1</span></div><div class="co">${ic('home', 13)}<span>main</span></div><div class="s"><span class="b"><i></i></span><span class="tr">Webhook retry policy</span></div></div>`

// ---- Settings → Your move
class Settings {
  constructor(host, theme) {
    this.host = host
    host.className = `set ${theme ? 'th-' + theme : ''}`
    this.st = 'rest'
    this.mode = 2
    this.render()
  }
  groups() {
    const all = SESSIONS.flatMap((s) => s.cards.map((c) => ({ ...c, s }))).sort(
      (a, b) => a.age - b.age
    )
    const go = all.filter((c) => c.src === 'judge')
    return {
      all,
      go,
      stay: all.filter((c) => c.src !== 'judge'),
      ses: new Set(go.map((c) => c.s.id)).size
    }
  }
  set(st, focus) {
    this.st = st
    this.render()
    if (focus) this.host.querySelector(focus)?.focus()
  }
  render() {
    const { all, go, stay, ses } = this.groups(),
      st = this.st,
      done = st === 'done'
    const row = {
      rest: `<button type="button" class="btn" data-x="ask">Start fresh from now</button><span>${go.length} cards would close</span>`,
      ask: `<button type="button" class="btn" data-x="no">Cancel</button><button type="button" class="btn pri" data-x="yes">Close ${go.length} cards</button><span>from ${ses} sessions</span>`,
      done: `<button type="button" class="btn" data-x="ask" disabled>Start fresh from now</button><span role="status">Closed ${go.length} cards. ${stay.length} still open.</span>`
    }[st]
    const hint = done
      ? `Showing cards filed since 2 Dec 2026, 14:32. The closed ones stay in the list below until 9 Dec.`
      : `Closes every card filed before now. The ${stay.length} mission and approval cards stay open. Closed cards stay in the list below for 7 days, and a session that asks again gets a new card.`
    const list = done ? [...stay, ...go] : all
    this.host.innerHTML = `<header>Settings</header><div class="mid"><nav>${['Appearance', 'Notifications', 'Startup', 'Hibernation', 'Your move', 'Cleanup', 'Containers', 'Keybindings'].map((t) => `<div class="${t === 'Your move' ? 'on' : ''}">${t}</div>`).join('')}</nav><div class="pane scrollable">
      <section><div class="eb">Your move</div><p class="intro">Harnu can read a session when it stops and tell you when the ball is yours: a question, a decision, a manual step. Each check is a few short, isolated Claude calls.</p>
      <div class="lb">Mode</div><div class="seg">${['Off', 'Observe', 'Live'].map((t, i) => `<button type="button" class="${i === this.mode ? 'on' : ''}" aria-pressed="${i === this.mode}">${t}</button>`).join('')}</div>
      <p class="hint" style="margin-top:6px">Harnu checks sessions and lists what it finds as cards in the Return here zone of the sidebar, with a running clock, until you deal with each one.</p><p class="hint">Each check uses your own Claude quota: about US$ 0.002 and several seconds.</p></section>
      <section data-fresh><div class="rw">${row}</div><p class="hint" style="margin-top:6px;min-height:33px">${hint}</p></section>
      <section><div class="rw"><button type="button" class="btn">Inspect selected session</button></div><p class="hint" style="margin-top:6px">Reads what the selected session wrote since the last check and judges it once.</p></section>
      <section><div class="eb">Stored cards · ${all.length}</div><div class="ls">${list
        .slice(0, 25)
        .map((c) => {
          const cl = done && c.src === 'judge'
          return `<div class="it ${cl ? 'cl' : ''}"><div class="h"><span class="k">${KIND[c.kind]}</span><span class="w tr">${c.s.folder} · ${esc(c.s.name)}</span><span class="e">Live · ${age(c.age)}${cl ? ' · closed · started fresh' : ''}</span></div><div class="a">${esc(c.ask)}</div></div>`
        })
        .join('')}</div></section></div></div>`
    this.host.onclick = (e) => {
      const x = e.target.closest('[data-x]')?.dataset.x
      if (x === 'ask') {
        const w = e.target.offsetWidth
        this.set('ask', '[data-x=no]')
        this.host.querySelector('[data-x=no]').style.minWidth = w + 'px'
      }
      if (x === 'no') this.set('rest', '[data-x=ask]')
      if (x === 'yes') this.set('done')
    }
    this.host.onkeydown = (e) => {
      if (e.key === 'Escape' && this.st === 'ask') {
        e.preventDefault()
        e.stopPropagation()
        this.set('rest', '[data-x=ask]')
      }
    }
  }
}
