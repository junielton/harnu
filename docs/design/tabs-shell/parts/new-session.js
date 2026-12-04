/* <mk-new client="claude-code|codex" [advanced] [only]> — today's NewSessionDialog, plus one row: the client.
 * Only clients found on this machine are listed. With one client the row is not there. */
const clients = [['claude-code', 'Claude Code'], ['codex', 'Codex'], ['gemini-cli', 'Gemini CLI'], ['opencode', 'OpenCode']]
const seg = (options, on = 0) => `<span class="segs" role="radiogroup">${options.map((o, i) => `<button type="button" class="seg sm${i === on ? ' on' : ''}${i ? ' mono' : ''}" role="radio" aria-checked="${i === on}">${o}</button>`).join('')}</span>`
const field = (label, hint, options) => `<div class="fld"><div class="fld-l">${label}</div><div class="fld-h">${hint}</div>${seg(options)}</div>`
const forms = {
  'claude-code': `<section><h4>Provider</h4><div class="fld"><div class="fld-l">Provider</div><div class="fld-h">Where this session runs. Default is the hosted Anthropic API.</div>${seg(['Anthropic default'])}</div></section>
    <section><h4>Model &amp; effort</h4>${field('Model', '--model — model alias. A full model id can go in Extra arguments.', ['Inherit', 'opus', 'sonnet', 'haiku', 'fable'])}${field('Effort', '--effort — reasoning effort level.', ['Inherit', 'low', 'medium', 'high', 'xhigh', 'max'])}${field('Permission mode', '--permission-mode — how tool permissions are handled.', ['Inherit', 'acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'])}</section>`,
  codex: `<section><h4>Model &amp; effort</h4><div class="fld"><div class="fld-l">Model</div><div class="fld-h">--model — model id.</div><span class="inp mono">Codex default</span></div>${field('Effort', 'model_reasoning_effort — reasoning effort level.', ['Inherit', 'low', 'medium', 'high'])}</section>
    <section><h4>Permissions</h4>${field('Approvals', '--ask-for-approval — when Codex asks before it runs a command.', ['Inherit', 'untrusted', 'on-request', 'never'])}${field('Sandbox', '--sandbox — what its commands can touch.', ['Inherit', 'read-only', 'workspace-write', 'danger-full-access'])}</section>`
}
define('mk-new', (el) => {
  const client = el.getAttribute('client') || 'claude-code'
  const open = el.hasAttribute('advanced')
  const close = gotoOf(el, 'close')
  el.innerHTML = `<div class="dlg" role="dialog" aria-modal="true" aria-label="New session" data-dsqa-part="new-session-dialog">
    <header class="dlg-h"><div><h2>New session</h2><div class="mono dlg-s">harnu</div></div><button type="button" class="dlg-x" title="Cancel" aria-label="Cancel" ${close}>${icon('x', 14)}</button></header>
    <div class="dlg-b"><p class="dlg-i">Start a new ${el.hasAttribute('only') ? 'Claude ' : ''}session in harnu.</p>
      ${el.hasAttribute('only') ? '' : `<div class="segs clients" role="radiogroup" aria-label="Client" data-dsqa-part="client-choice">${clients.map(([id, name]) => `<button type="button" class="seg${id === client ? ' on' : ''}" role="radio" aria-checked="${id === client}" ${gotoOf(el, id)}><img src="${el.getAttribute('assets') || '../assets/'}${id}.svg" width="14" height="14" alt="">${name}</button>`).join('')}</div>`}
      <button type="button" class="adv${open ? ' open' : ''}" aria-expanded="${open}" ${gotoOf(el, 'advanced')}>${icon('right', 13)}<span>Advanced — launch options</span></button>
      ${open ? `<div class="form"><p class="form-i">Overrides for just this one session. Empty fields inherit the folder and global startup options.</p>${forms[client]}</div>` : ''}</div>
    <footer class="dlg-f"><button type="button" class="b-cancel" ${close}>Cancel</button><button type="button" class="b-start" ${close}>Start session</button></footer></div>`
})
