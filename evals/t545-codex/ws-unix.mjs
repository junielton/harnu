// A minimal WebSocket client over a Unix domain socket, with no dependency.
// `codex app-server --listen unix://PATH` speaks WebSocket over the socket
// (codex-rs/app-server-transport/src/transport/unix_socket.rs, run_control_socket_acceptor:
// accept_hdr_async_with_config on the UnixStream), not newline-delimited JSON as stdio does.
// Text frames only; answers pings; enough for a spike, not production code.
import net from 'node:net'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'

export function connectUnixWebSocket(socketPath, { path = '/', timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ path: socketPath })
    const key = crypto.randomBytes(16).toString('base64')
    const timer = setTimeout(() => {
      sock.destroy()
      reject(new Error('websocket handshake timeout'))
    }, timeoutMs)
    let buf = Buffer.alloc(0)
    let upgraded = false
    const ws = new EventEmitter()
    ws.headers = {}
    ws.send = (text) => sock.write(frame(0x1, Buffer.from(text, 'utf8')))
    ws.close = () => {
      try {
        sock.write(frame(0x8, Buffer.alloc(0)))
      } catch {
        // best effort
      }
      sock.end()
    }
    ws.destroy = () => sock.destroy()
    sock.on('connect', () => {
      sock.write(
        `GET ${path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      )
    })
    sock.on('error', (e) => {
      clearTimeout(timer)
      if (!upgraded) reject(e)
      else ws.emit('error', e)
    })
    sock.on('close', () => ws.emit('close'))
    let fragments = []
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      if (!upgraded) {
        const end = buf.indexOf('\r\n\r\n')
        if (end < 0) return
        const head = buf.subarray(0, end).toString('latin1')
        buf = buf.subarray(end + 4)
        if (!/^HTTP\/1\.1 101/.test(head)) {
          clearTimeout(timer)
          reject(new Error('websocket upgrade refused: ' + head.split('\r\n')[0]))
          sock.destroy()
          return
        }
        for (const line of head.split('\r\n').slice(1)) {
          const i = line.indexOf(':')
          if (i > 0) ws.headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim()
        }
        upgraded = true
        clearTimeout(timer)
        resolve(ws)
      }
      for (;;) {
        if (buf.length < 2) return
        const fin = (buf[0] & 0x80) !== 0
        const op = buf[0] & 0x0f
        let len = buf[1] & 0x7f
        let off = 2
        if (len === 126) {
          if (buf.length < 4) return
          len = buf.readUInt16BE(2)
          off = 4
        } else if (len === 127) {
          if (buf.length < 10) return
          len = Number(buf.readBigUInt64BE(2))
          off = 10
        }
        if (buf.length < off + len) return
        const payload = buf.subarray(off, off + len)
        buf = buf.subarray(off + len)
        if (op === 0x9) sock.write(frame(0xa, payload))
        else if (op === 0x8) sock.end()
        else if (op === 0x1 || op === 0x2 || op === 0x0) {
          fragments.push(payload)
          if (fin) {
            const msg = Buffer.concat(fragments).toString('utf8')
            fragments = []
            ws.emit('message', msg)
          }
        }
      }
    })
  })
}

function frame(op, payload) {
  const mask = crypto.randomBytes(4)
  let head
  if (payload.length < 126) {
    head = Buffer.from([0x80 | op, 0x80 | payload.length])
  } else if (payload.length < 65536) {
    head = Buffer.alloc(4)
    head[0] = 0x80 | op
    head[1] = 0x80 | 126
    head.writeUInt16BE(payload.length, 2)
  } else {
    head = Buffer.alloc(10)
    head[0] = 0x80 | op
    head[1] = 0x80 | 127
    head.writeBigUInt64BE(BigInt(payload.length), 2)
  }
  const masked = Buffer.alloc(payload.length)
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4]
  return Buffer.concat([head, mask, masked])
}
