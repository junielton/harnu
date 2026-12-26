/**
 * The terminal side of `connector-signin-trial.mjs`: when the command must not start, how it asks, and how it
 * ends (docs/dev/connector-signin-trial.md).
 *
 * The person pastes a secret here. The command therefore holds the terminal from its first moment to its last:
 * nothing typed is echoed by the terminal itself, and what nobody asked for is dropped instead of being left
 * to the shell, which would show it and remember it. This file loads nothing but Node's own modules, so that
 * it holds the terminal before anything else can fail.
 */
import { execFile } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

const LINKED_APPS = 'https://myaccount.google.com/linkedapps'

/** Ends a step of the trial with a kind that the trial has a sentence for. */
export class Stop extends Error {
  constructor(kind, note = '') {
    super(kind)
    this.kind = kind
    this.note = note
  }
}

/** With one of these, Node could print what is sent, load other code, or trust a false Google. */
const UNSAFE = [
  'NODE_DEBUG',
  'NODE_DEBUG_NATIVE',
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_EXTRA_CA_CERTS',
  'NODE_USE_SYSTEM_CA',
  'NODE_USE_ENV_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'OPENSSL_CONF',
  'LD_PRELOAD',
  'DYLD_INSERT_LIBRARIES',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY'
]

/** Why the command must not start, or `null`. */
export function refuseStart({ argv, env, tty }) {
  if (argv.length) {
    return 'This command takes no arguments. It asks for the client ID and the secret by itself.'
  }
  const set = Object.keys(env).filter((name) => env[name] && UNSAFE.includes(name.toUpperCase()))
  if (set.length) {
    return `This could show or misdirect the sign-in. Run this first, then the command again: unset ${set.join(' ')}`
  }
  if (!tty) return 'Run this yourself in a terminal: it asks for a secret with hidden input.'
  return null
}

/** The command that opens an address in the person's browser. No shell reads the address. */
export function browserCommand(platform, address) {
  if (platform === 'darwin') return ['/usr/bin/open', [address]]
  if (platform === 'win32') return ['rundll32', ['url.dll,FileProtocolHandler', address]]
  return ['xdg-open', [address]]
}

function openInBrowser(address) {
  return new Promise((resolve, reject) => {
    const [command, args] = browserCommand(process.platform, address)
    execFile(command, args, (error) => (error ? reject(error) : resolve()))
  })
}

/**
 * Takes the terminal over until `close`. Raw mode stays on all the time, so the terminal shows nothing by
 * itself and Ctrl+C arrives as a character: both have to be handled here, between the questions too.
 *
 * @param stop an AbortController: Ctrl+C and a closed window abort it
 */
export function openTerminal({ input, output, stop, quietMs = 500 }) {
  const decoder = new StringDecoder('utf8')
  let question = null
  let lastInput = 0
  const say = (text) => void output.write(`${text}\n`)

  const read = (char) => {
    if (char === '\x03') return stop.abort()
    // Nobody asked: dropped.
    if (!question) return
    const { hidden } = question
    if (char === '\x04') stop.abort()
    else if (char === '\r' || char === '\n') question.end(hidden ? '(received)' : '')
    else if (char === '\x7f' || char === '\b') {
      if (question.typed && !hidden) output.write('\b \b')
      question.typed = question.typed.slice(0, -1)
    } else if (char >= ' ') {
      question.typed += char
      if (!hidden) output.write(char)
    }
  }
  const onData = (part) => {
    lastInput = Date.now()
    // Some terminals put marks around pasted text.
    const text = decoder.write(part).replaceAll('\x1b[200~', '').replaceAll('\x1b[201~', '')
    for (const char of text) read(char)
  }
  // The window is gone: there is nobody left to ask, and the sign-in still has to be ended.
  const onGone = () => stop.abort()

  input.on('error', onGone)
  input.on('end', onGone)
  output.on('error', onGone)
  input.setRawMode(true)
  input.on('data', onData)
  input.resume()

  return {
    say,
    /** Asks one question. A hidden answer is not shown, not even its length. */
    ask(text, { hidden }) {
      return new Promise((resolve, reject) => {
        const onStop = () => {
          question = null
          output.write('\n')
          reject(new Stop('stopped'))
        }
        output.write(text)
        if (stop.signal.aborted) return onStop()
        stop.signal.addEventListener('abort', onStop, { once: true })
        question = {
          hidden,
          typed: '',
          end(last) {
            const { typed } = question
            question = null
            stop.signal.removeEventListener('abort', onStop)
            say(last)
            resolve(typed)
          }
        }
      })
    },
    /** Swallows what still arrives until it is quiet, and only then gives the terminal back to the shell. */
    async close() {
      const start = Date.now()
      lastInput = start
      while (Date.now() - lastInput < quietMs && Date.now() - start < 20 * quietMs) {
        await new Promise((resolve) => setTimeout(resolve, quietMs / 10))
      }
      input.off('data', onData)
      input.setRawMode(false)
      input.pause()
    }
  }
}

/**
 * The command. Only a test passes something: a stand-in on this computer, and what opens its address. Nothing
 * in the command's arguments or its environment can do that.
 */
export async function main({ standIn, openBrowser = openInBrowser } = {}) {
  const { stdin: input, stdout: output, stderr } = process
  const tty = Boolean(input.isTTY && output.isTTY)
  const refusal = refuseStart({ argv: process.argv.slice(2), env: process.env, tty })
  if (!tty) {
    console.error(refusal)
    process.exit(1)
  }

  stderr.on('error', () => {})
  // Stopping ends the sign-in first, so it can take a moment.
  const stop = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => stop.abort())
  const terminal = openTerminal({ input, output, stop })
  const leave = async (code) => {
    terminal.say(
      '\nPaste nothing here any more: the shell would show it and remember it. To try again, start the command first.'
    )
    await terminal.close()
    process.exit(code)
  }
  if (refusal) {
    terminal.say(refusal)
    return leave(1)
  }

  // Node would print the whole error, and errors can hold what was sent. A stop ends the sign-in if it can.
  const byHand = `End the sign-in by hand at ${LINKED_APPS}`
  let broken = false
  for (const event of ['uncaughtException', 'unhandledRejection']) {
    process.on(event, () => {
      if (broken) return
      broken = true
      terminal.say(`\nThe trial broke off. If no line below says that Google ended it: ${byHand}`)
      stop.abort()
      setTimeout(() => leave(1), 90_000)
    })
  }

  let runTrial
  try {
    ;({ runTrial } = await import('./connector-signin-trial-core.mjs'))
  } catch {
    terminal.say('A library is missing. Run `npm install` in this folder, then the command again.')
    return leave(1)
  }
  try {
    const { ask, say } = terminal
    const { ok, block } = await runTrial({ ask, openBrowser, say, signal: stop.signal, standIn })
    say(`\n${block}`)
    return leave(ok && !broken ? 0 : 1)
  } catch {
    terminal.say(`\nThe trial broke off. ${byHand}`)
    return leave(1)
  }
}
