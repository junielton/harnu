// The program the typing-path measurement types into (spec 2026-12-09, S-1). It puts its terminal in
// raw mode and answers the n-th byte it reads with `ESC ] 7777 ; <n> BEL`, which xterm parses and
// draws nothing for. So each echo is matched to its key by number, not by text. Token 0 is sent once,
// when raw mode is on, so the driver knows it can start typing. Ctrl+C or Ctrl+D ends it.
if (!process.stdin.isTTY) {
  console.error('echo-token.mjs needs a terminal')
  process.exit(1)
}

const token = (n) => `\x1b]7777;${n}\x07`
let count = 0

process.stdin.setRawMode(true)
process.stdin.on('data', (bytes) => {
  let reply = ''
  for (const byte of bytes) {
    if (byte === 3 || byte === 4) process.exit(0)
    reply += token(++count)
  }
  process.stdout.write(reply)
})
process.stdout.write(token(0))
