/* eslint-disable no-control-regex -- terminal sequences are control characters */
/**
 * No xterm in a window answers a terminal query (spec 2026-12-09 typing path, S-5a): the PTY
 * host's screen model is the only answerer, so a hidden PTY is answered and a shown one is not
 * answered twice.
 *
 * Every terminal the renderer builds goes through here, after its addons are loaded. The reply is
 * dropped where all of them leave, not by swallowing the sequence in the parser: a sequence that
 * reports and also changes state (`OSC 10 ; #102030 ; ? ST`, the sixel palette set) keeps the
 * change.
 */

/** Every reply xterm 6.0.0 and `@xterm/addon-image` send that is not what the user did. */
const REPLY_FORMS: readonly RegExp[] = [
  /^\x1b\[[?>=][\d;]*c$/, // device attributes
  /^\x1b\[0n$/, // device status
  /^\x1b\[\??\d+;\d+R$/, // cursor position
  /^\x1b\[\??\d+;\d\$y$/, // DECRQM
  /^\x1b\[[468];\d+;\d+t$/, // window and cell size
  /^\x1b\[\?[\d;]+S$/, // XTSMGRAPHICS
  /^\x1b\](?:4;\d+|1[012]);rgb:[\da-f/]+(?:\x1b\\|\x07)$/, // colour reports
  /^\x1bP[01]\$r[^\x1b]*\x1b\\$/ // DECRQSS
]

/** Whether `data` is a reply to a query. Focus and mouse reports are input, and are not. */
export const isQueryReply = (data: string): boolean => REPLY_FORMS.some((form) => form.test(data))

interface CoreService {
  triggerDataEvent(data: string, wasUserInput?: boolean): void
}

/** Stop `term` answering. What the user types, pastes, focuses or clicks still leaves it. */
export function silenceTerminalQueries(term: object): void {
  // The same private path the image addon sends its own replies through.
  const core = (term as { _core?: { coreService?: CoreService } })._core?.coreService
  // A test's stand-in terminal has no internals, and answers nothing to begin with.
  if (!core) return
  const send = core.triggerDataEvent.bind(core)
  core.triggerDataEvent = (data, wasUserInput) => {
    // A key can look like a report (Ctrl+F3 is one cursor position): only what the user did not
    // do is a reply.
    if (!wasUserInput && isQueryReply(data)) return
    send(data, wasUserInput)
  }
}
