/**
 * What a bot's commands may reach on this computer (ADR-0030): its own addresses, a proxy, and the one socket of
 * the SSH agent, as they are looked up at a start. The agent here is a plain socket of the test's own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { createServer, type Server } from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { networkFacts, ownAddresses, proxyNamed, sshAgentSocket } from '../../src/main/bots/network'
import { endsWith, makePipe } from '../helpers/pipe'
import { mkRealTmp } from '../helpers/tmp'

let root = ''
let servers: Server[] = []
const realHome = process.env.HOME
beforeEach(() => {
  // Short: the path of a socket has at most 104 bytes on macOS.
  root = mkRealTmp('hn-')
  process.env.HOME = root
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
  for (const s of servers) await new Promise((r) => s.close(r))
  servers = []
  await fs.rm(root, { recursive: true, force: true })
})

async function socket(name: string): Promise<string> {
  const at = path.join(root, name)
  await fs.mkdir(path.dirname(at), { recursive: true })
  const server = createServer()
  servers.push(server)
  await new Promise<void>((r) => server.listen(at, r))
  return at
}

describe('the addresses of this computer', () => {
  const of = (...all: Partial<os.NetworkInterfaceInfo>[]) =>
    ownAddresses(() => ({ en0: all as os.NetworkInterfaceInfo[] }))

  it('are named as the sandbox compares them, a link-local one in both forms', () => {
    expect(
      of(
        { family: 'IPv4', address: '192.0.2.7' },
        { family: 'IPv6', address: '2001:DB8::7', scopeid: 0 },
        { family: 'IPv6', address: 'fe80::1', scopeid: 1 },
        { family: 'IPv6', address: 'fe80::a:b%en0', scopeid: 30 }
      )
    ).toEqual({
      ownAddresses: [
        '192.0.2.7',
        '[2001:db8::7]',
        '[fe80::1]',
        '[fe80:1::1]',
        '[fe80::a:b]',
        '[fe80:1e::a:b]'
      ],
      allAddresses: true
    })
  })

  it('are not all known when the system says none or fails', () => {
    const none = { ownAddresses: [], allAddresses: false }
    expect(of()).toEqual(none)
    expect(
      ownAddresses(() => {
        throw Object.assign(new Error('x'), { code: 'EPERM' })
      })
    ).toEqual(none)
  })

  it.each([
    ['fe80::1', 0],
    ['fe90::1', 1]
  ])(
    '%s with zone %i is one Harnu cannot spell in full, and the others stay named',
    (address, scopeid) => {
      const odd = { family: 'IPv6', address, scopeid } as const
      const known = { family: 'IPv4', address: '192.0.2.7' } as const
      for (const all of [
        [odd, known],
        [known, odd]
      ]) {
        const said = of(...all)
        expect(said.allAddresses).toBe(false)
        expect([...said.ownAddresses].sort()).toEqual(['192.0.2.7', `[${address}]`])
      }
    }
  )

  it('of the computer this runs on are all there', () => {
    const own = ownAddresses().ownAddresses
    for (const a of Object.values(os.networkInterfaces()).flatMap((l) => l ?? []))
      expect(own).toContain(a.family === 'IPv4' ? a.address : `[${a.address}]`)
  })
})

describe('a proxy', () => {
  const URL = 'http://192.0.2.1:8080'
  const put = async (name: string, text: string): Promise<string> => {
    const at = path.join(root, name)
    await fs.mkdir(path.dirname(at), { recursive: true })
    await fs.writeFile(at, text)
    return at
  }

  it.each(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'])(
    'is one in %s',
    async (name) => {
      expect(await proxyNamed({ [name]: URL }, undefined, [])).toBe(true)
      expect(await proxyNamed({ [name]: '' }, undefined, [])).toBe(false)
    }
  )

  it('is not what only looks like one', async () => {
    const env = { NO_PROXY: '*', SOME_HTTP_PROXY_URL: URL, PATH: '/bin' }
    expect(await proxyNamed(env, undefined, [])).toBe(false)
  })

  it('is one in `env` of Claude Code’s own file, in the home and where `CLAUDE_CONFIG_DIR` points', async () => {
    const said = JSON.stringify({ env: { https_proxy: URL } })
    const config = path.join(root, 'config')
    await put('config/.claude.json', said)
    expect(await proxyNamed({}, undefined, [])).toBe(false)
    expect(await proxyNamed({}, config, [])).toBe(true)
    await put('.claude.json', JSON.stringify({ env: {}, history: ['HTTPS_PROXY=x'] }))
    expect(await proxyNamed({}, undefined, [])).toBe(false)
    await put('.claude.json', said)
    expect(await proxyNamed({}, undefined, [])).toBe(true)
    await fs.rm(path.join(root, '.claude.json'))
    await put('.claude/.config.json', said)
    expect(await proxyNamed({}, undefined, [])).toBe(true)
  })

  it('is one in the settings an administrator sends, in the home and where `CLAUDE_CONFIG_DIR` points', async () => {
    const said = JSON.stringify({ sandbox: { network: { httpProxyPort: 8080 } } })
    const config = path.join(root, 'conf')
    await put('conf/remote-settings.json', said)
    expect(await proxyNamed({}, undefined, [])).toBe(false)
    expect(await proxyNamed({}, config, [])).toBe(true)
    await put('.claude/remote-settings.json', '{"env":{"A":"b"}}')
    expect(await proxyNamed({}, undefined, [])).toBe(false)
    await put('.claude/remote-settings.json', said)
    expect(await proxyNamed({}, undefined, [])).toBe(true)
  })

  it('may be one in a file that cannot be read', async () => {
    await put('.claude.json', '{"env":')
    expect(await proxyNamed({}, undefined, [])).toBe(true)
    await fs.rm(path.join(root, '.claude.json'))
    await fs.mkdir(path.join(root, '.claude.json'))
    expect(await proxyNamed({}, undefined, [])).toBe(true)
  })

  it.each(['.claude.json', '.claude/.config.json', '.claude/remote-settings.json'])(
    'may be one when `%s` is a pipe, which holds nothing up',
    async (name) => {
      const at = await put(name, '{}')
      await makePipe(at)
      expect(await endsWith(proxyNamed({}, undefined, []), [at])).toBe(true)
    }
  )

  it.each([
    ['a variable', '{"env":{"HTTPS_PROXY":"x"}}'],
    ['a port of the sandbox', '{"sandbox":{"network":{"httpProxyPort":1}}}'],
    ['a program that answers for the settings', '{"policyHelper":{"path":"/x"}}'],
    ['a binary property list', 'h\0t\0t\0p\0s\0_\0p\0r\0o\0x\0y\0']
  ])('is one in the settings of an administrator: %s', async (_what, text) => {
    const file = await put('m/managed-settings.json', text)
    const folder = path.join(root, 'm/managed-settings.d')
    expect(await proxyNamed({}, undefined, [file])).toBe(true)
    await put('m/managed-settings.d/10-a.json', text)
    expect(await proxyNamed({}, undefined, [folder])).toBe(true)
    await fs.writeFile(file, '{"env":{"A":"b"}}')
    expect(await proxyNamed({}, undefined, [file, path.join(root, 'none')])).toBe(false)
  })
})

describe('the socket of the SSH agent', () => {
  const find = (at: string | undefined, mayWrite: string[] = []) =>
    sshAgentSocket(at === undefined ? {} : { SSH_AUTH_SOCK: at }, mayWrite, 'darwin')

  it('is the one the environment names, on macOS only', async () => {
    const at = await socket('a.sock')
    expect(await find(at)).toBe(at)
    for (const other of ['linux', 'win32'] as const)
      expect(await sshAgentSocket({ SSH_AUTH_SOCK: at }, [], other)).toBeNull()
  })

  it('is none without a name, with a relative one, one that is gone, a file or a folder', async () => {
    await fs.writeFile(path.join(root, 'file'), '')
    for (const at of [undefined, '', 'a.sock', './a.sock', `${root}/none`, `${root}/file`, root])
      expect(await find(at)).toBeNull()
  })

  it('is none when only a first `/` is missing', async () => {
    const at = await socket('a.sock')
    expect(await find(at.slice(1))).toBeNull()
  })

  it('is none in the temporary folder every command in the sandbox may write to', async () => {
    const temp = `/tmp/claude-${process.getuid!()}`
    const made = await fs.mkdir(temp, { recursive: true })
    const folder = await fs.mkdtemp(path.join(temp, 'hn-'))
    try {
      const server = createServer()
      servers.push(server)
      const at = path.join(folder, 's')
      await new Promise<void>((r) => server.listen(at, r))
      expect(await find(at)).toBeNull()
      expect(await find(await fs.realpath(at))).toBeNull()
      await fs.symlink(at, path.join(root, 'to-temp'))
      expect(await find(path.join(root, 'to-temp'))).toBeNull()
    } finally {
      await fs.rm(made ? temp : folder, { recursive: true, force: true })
    }
  })

  it('is none when it belongs to another user', async () => {
    const at = await socket('a.sock')
    const uid = process.getuid!()
    vi.spyOn(process, 'getuid').mockReturnValue(uid + 1)
    expect(await find(at)).toBeNull()
  })

  it('is where a link leads, never the link', async () => {
    const at = await socket('real/a.sock')
    await fs.symlink(at, path.join(root, 'link'))
    await fs.symlink('real', path.join(root, 'folder'))
    expect(await find(path.join(root, 'link'))).toBe(at)
    expect(await find(path.join(root, 'folder/a.sock'))).toBe(at)
    await fs.mkdir(path.join(root, 'real/deep'))
    await fs.symlink('real/deep', path.join(root, 'deep'))
    await fs.symlink('deep/../a.sock', path.join(root, 'up'))
    expect(await find(path.join(root, 'up'))).toBe(at)
    expect(await find(`${root}/deep/../a.sock`)).toBe(at)
    await fs.symlink('loop', path.join(root, 'loop'))
    expect(await find(path.join(root, 'loop'))).toBeNull()
  })

  it('is none where a bot can write, at its end or at any link on the way', async () => {
    const at = await socket('out/a.sock')
    const inside = await socket('work/a.sock')
    const work = path.join(root, 'work')
    expect(await find(inside, [work])).toBeNull()
    await fs.symlink(at, path.join(work, 'hop'))
    await fs.symlink(path.join(work, 'hop'), path.join(root, 'first'))
    expect(await find(path.join(root, 'first'))).toBe(at)
    expect(await find(path.join(root, 'first'), [work])).toBeNull()
    expect(await find(path.join(root, 'first'), [work.toUpperCase()])).toBeNull()
    expect(await find(at, [work])).toBe(at)
  })

  it('is none when a bot can write where an agent loads libraries from', async () => {
    const at = await socket('a.sock')
    for (const p of [
      '/usr/local/lib/x',
      '/usr/local/lib64',
      '/usr/lib/x',
      '/usr/local',
      '/USR/Local',
      '/'
    ])
      expect(await find(at, [p]), p).toBeNull()
    expect(await find(at, ['/usr/local/src/x', '/usr/share'])).toBe(at)
  })

  it('is none when its name could be read as a pattern', async () => {
    for (const name of ['a*.sock', 'a?.sock', 'a[b].sock', 'a{b}.sock'])
      expect(await find(await socket(name))).toBeNull()
  })
})

it('all of it is looked up for one start', async () => {
  const env = { SSH_AUTH_SOCK: await socket('a.sock'), HTTPS_PROXY: 'http://192.0.2.1:8080' }
  const facts = await networkFacts({ env, mayWrite: [] })
  expect(facts).toEqual({
    agentSocket: process.platform === 'darwin' ? env.SSH_AUTH_SOCK : null,
    proxy: true,
    ...ownAddresses()
  })
})
