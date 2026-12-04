/* What the Fleet knows about each session on top of the sidebar: its last line, how long it has been in
 * this state, three lines of its terminal, and its last two hours ([minutes ago from, to, state]). */
const fleetFacts = {
  s6: ['Keep the strip visible on hover?', '11m', ['Update(SessionTuck.vue) +38 −9', 'Bash(npm test -- tuck) 24 passed', '? Keep the strip visible on hover?'], [[96, 11, 'working'], [11, 0, 'needs']]],
  a1: ['Allow Bash? npm run migrate -- --step 3', '4m', ['Read(migrations/003_limiter.ts)', 'Update(limiter.config.ts) +12 −4', '? Bash(npm run migrate -- --step 3)'], [[120, 71, 'working'], [71, 58, 'needs'], [58, 4, 'working'], [4, 0, 'needs']]],
  e1: ['exit 1 · vite build failed', '12m', ['Update(package.json) vite ^7.0.0', 'Bash(npm run build)', '✗ exit 1 · vite build failed'], [[41, 12, 'working'], [12, 0, 'errored']]],
  s1: ['Building screens/sidebar.html', '38s', ['Read(design.md) 345 lines', 'Write(parts/tree.js)', '✻ Building screens/sidebar.html'], [[118, 97, 'working'], [64, 0, 'working']]],
  s4: ['Wiring the connection chip', '6m', ['Read(HelperPane.vue) 412 lines', 'Update(HelperPane.vue) +31 −8', '✻ Wiring the connection chip'], [[52, 33, 'working'], [33, 27, 'needs'], [27, 0, 'working']]],
  a2: ['Bash(npm test -- limiter)', '2m', ['Update(middleware/limit.ts) +54', 'Write(limit.spec.ts)', '✻ Bash(npm test -- limiter)'], [[74, 0, 'working']]],
  a3: ['Running k6 against the limiter', '9m', ['Write(load/limiter.js)', 'Bash(k6 run load/limiter.js)', '✻ 412 req/s · 0 failed'], [[30, 0, 'working']]],
  p1: ['Read(src/auth/redirect.ts)', '1m', ['Grep("returnTo") 9 files', 'Read(src/auth/guard.ts)', '✻ Read(src/auth/redirect.ts)'], [[19, 0, 'working']]],
  p2: ['Update(BillingTable.vue) +48 −6', '3m', ['Read(BillingTable.vue)', 'Update(BillingTable.vue) +48 −6', '✻ Adding the empty row'], [[108, 80, 'working'], [46, 0, 'working']]],
  w1: ['Reproducing the repeat on page 2', '5m', ['Read(api/cursor.py)', 'Bash(python repro.py)', '✻ Row 50 shows on both pages'], [[24, 0, 'working']]],
  w2: ['Bash(pytest tests/cursor)', '1m', ['Write(tests/cursor/test_ties.py)', 'Bash(pytest tests/cursor)', '✻ 31 passed · 2 running'], [[37, 0, 'working']]],
  s3: ['Ctrl-click opens OSC 8 links', '22m', ['Bash(npm test -- osc8) 18 passed', 'Bash(git push)', '✓ Ctrl-click opens OSC 8 links'], [[88, 22, 'working']]],
  a5: ['GET /healthz answers with the build', '47m', ['Update(routes/health.ts) +22', 'Bash(curl :3000/healthz) 200', '✓ GET /healthz answers with the build'], [[93, 47, 'working']]],
  e2: ['Hero copy in three lengths', '1h', ['Read(content/hero.md)', 'Update(content/hero.md) +14 −9', '✓ Hero copy in three lengths'], [[104, 60, 'working']]]
}
const fleetStates = [
  ['needs', 'Needs you'],
  ['errored', 'Failed'],
  ['working', 'Working'],
  ['done', 'Done']
]
/* The same workspace at four moments. A level says which sessions are urgent; the others work. */
const levels = {
  quiet: {},
  one: { a1: 'needs' },
  busy: { s6: 'needs', a1: 'needs', e1: 'errored' },
  failed: { e1: 'errored' }
}
const urgentIds = ['s6', 'a1', 'e1']
const atLevel = (level, render) => {
  const all = [...allSessions, ...folders.flatMap((f) => f.checkouts.flatMap((c) => c.sessions))].filter((s) => urgentIds.includes(s.id))
  const before = all.map((s) => s.status)
  all.forEach((s) => { s.status = levels[level][s.id] || 'working' })
  render()
  all.forEach((s, i) => { s.status = before[i] })
}
const fresh = { one: { a1: 'now' }, failed: { e1: 'now' } }
const fleetAt = (level) =>
  fleetStates.flatMap(([state]) =>
    Object.entries(fleetFacts)
      .map(([id, [line, since, log]]) => {
        const s = allSessions.find((x) => x.id === id)
        const status = urgentIds.includes(id) ? levels[level][id] || 'working' : s.status
        return { ...s, status, line: urgentIds.includes(id) && status === 'working' ? log[1] : line, since: fresh[level]?.[id] || since }
      })
      .filter((s) => s.status === state)
  )
const mark = (s) => (s.status === 'done' ? `<span class="mk-done">${icon('done', 12, 'Done')}</span>` : ring(s.status))
/* Reads <prefix>-data-goto from a host element, so a part's button navigates where its screen says. */
const gotoOf = (el, prefix) => {
  const to = el.getAttribute(`${prefix}-data-goto`)
  return to ? `data-goto='${to}'` : ''
}
