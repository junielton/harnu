import { describe, expect, it } from 'vitest'
import { checkCurl, checkSandbox, type SandboxProbeDeps } from '../../src/main/bots/sandbox-probe'

/** A computer with these programs, where each `bwrap` run answers by what it was asked to start. */
function computer(
  platform: NodeJS.Platform,
  programs: readonly string[],
  answers: { starts?: boolean; nests?: boolean } = {}
): SandboxProbeDeps & { ran: string[][] } {
  const ran: string[][] = []
  return {
    ran,
    platform,
    has: async (name) => programs.includes(name),
    runs: async (_cmd, args) => {
      ran.push(args)
      return args.includes('unshare') ? (answers.nests ?? true) : (answers.starts ?? true)
    }
  }
}

const LINUX = ['bwrap', 'socat', 'unshare']

describe('whether the sandbox can start', () => {
  it('has none on Windows', async () => {
    expect(await checkSandbox(computer('win32', []))).toEqual({ ok: false, why: 'windows' })
  })

  it('needs `sandbox-exec` on macOS', async () => {
    expect(await checkSandbox(computer('darwin', ['/usr/bin/sandbox-exec']))).toEqual({ ok: true })
    expect(await checkSandbox(computer('darwin', []))).toEqual({ ok: false, why: 'missing' })
  })

  it('names the install command on Linux when a program is missing', async () => {
    expect(await checkSandbox(computer('linux', ['bwrap', 'apt-get']))).toEqual({
      ok: false,
      why: 'missing',
      command: 'sudo apt-get install bubblewrap socat'
    })
  })

  it('can start on Linux when bubblewrap starts and a user namespace can be made inside it', async () => {
    const pc = computer('linux', LINUX)
    expect(await checkSandbox(pc)).toEqual({ ok: true })
    expect(pc.ran).toHaveLength(2)
  })

  it('cannot start when bubblewrap itself does not', async () => {
    const pc = computer('linux', LINUX, { starts: false })
    expect(await checkSandbox(pc)).toEqual({ ok: false, why: 'cannot-start' })
    expect(pc.ran).toHaveLength(1)
  })

  // Ubuntu's AppArmor rule for bubblewrap (measured on 26.04, Claude Code 2.1.358): bubblewrap starts, what it
  // starts holds no capability, and Claude Code's helper then cannot make its own namespaces. Every command fails.
  it('cannot start when bubblewrap starts and no user namespace can be made inside it', async () => {
    const pc = computer('linux', LINUX, { nests: false })
    expect(await checkSandbox(pc)).toEqual({ ok: false, why: 'cannot-start' })
    const inside = pc.ran[1]
    expect(inside.slice(inside.indexOf('unshare'))).toEqual([
      'unshare',
      '--user',
      '--map-root-user',
      '--pid',
      '--fork',
      'true'
    ])
    expect(inside).toEqual(expect.arrayContaining(['--unshare-user', '--unshare-pid', '--proc']))
  })

  it('does not ask for a user namespace where `unshare` is missing: bubblewrap starting is all it knows', async () => {
    const pc = computer('linux', ['bwrap', 'socat'])
    expect(await checkSandbox(pc)).toEqual({ ok: true })
    expect(pc.ran).toHaveLength(1)
  })
})

describe('whether the program that brings the hooks of a bot is there', () => {
  it.each(['/usr/bin/curl', '/bin/curl', '/run/current-system/sw/bin/curl'])(
    'finds %s',
    async (at) => {
      expect(await checkCurl(computer('linux', [at, 'apt-get']))).toEqual({ ok: true })
    }
  )

  it('takes none from another folder, and names the install command', async () => {
    // The hook does not look in the PATH either.
    const elsewhere = ['curl', '/usr/local/bin/curl']
    expect(await checkCurl(computer('linux', [...elsewhere, 'dnf']))).toEqual({
      ok: false,
      command: 'sudo dnf install curl'
    })
    expect(await checkCurl(computer('linux', elsewhere))).toEqual({ ok: false })
  })
})
