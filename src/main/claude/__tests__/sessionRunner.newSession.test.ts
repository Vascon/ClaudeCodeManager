import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'

vi.mock('../finder', () => ({
  findClaudeExecutable: vi.fn(async () => 'C:\\fake\\claude.exe'),
  claudeSupportsFlag: vi.fn(async () => true)
}))

vi.mock('../usageService', () => ({
  getClaudeUsage: vi.fn(async () => ({
    available: false,
    reason: 'fetch_failed',
    subscriptionType: null,
    fiveHour: null,
    sevenDay: null,
    sevenDaySonnet: null,
    fetchedAt: new Date().toISOString()
  }))
}))

const spawnMock = vi.fn()
vi.mock('child_process', () => ({
  spawn: (...args: unknown[]) => spawnMock(...args)
}))

import { SessionRunner } from '../sessionRunner'

function makeFakeProcess() {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter & { setEncoding: ReturnType<typeof vi.fn> }
    stderr: EventEmitter & { setEncoding: ReturnType<typeof vi.fn> }
    stdin: { write: ReturnType<typeof vi.fn>; writable: boolean; end: ReturnType<typeof vi.fn> }
    kill: ReturnType<typeof vi.fn>
    killed: boolean
    exitCode: number | null
    pid: number
  }
  proc.stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
  proc.stderr = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
  proc.stdin = { write: vi.fn(), writable: true, end: vi.fn() }
  proc.kill = vi.fn(() => {
    proc.killed = true
    proc.exitCode = 0
    queueMicrotask(() => proc.emit('close', 0))
  })
  proc.killed = false
  proc.exitCode = null
  proc.pid = 4242
  return proc
}

describe('SessionRunner new-session resume safety', () => {
  beforeEach(() => {
    spawnMock.mockReset()
    spawnMock.mockImplementation(() => makeFakeProcess())
  })

  it('does not allow --resume before Claude binds a session id', async () => {
    const runner = new SessionRunner('temp-uuid', {
      cwd: 'C:\\proj',
      existingSession: false
    })
    expect(runner.canResumeSession()).toBe(false)

    await runner.start({ resume: false, prompt: 'hi' })
    const args = spawnMock.mock.calls[0]?.[1] as string[]
    expect(args.includes('--resume')).toBe(false)

    const remapped = new Promise<string>((resolve) => {
      runner.once('session-id', (realId: string) => resolve(realId))
    })

    const proc = spawnMock.mock.results[0]?.value as ReturnType<typeof makeFakeProcess>
    proc.stdout.emit(
      'data',
      JSON.stringify({
        type: 'system',
        subtype: 'init',
        session_id: 'real-session-id'
      }) + '\n'
    )

    await expect(remapped).resolves.toBe('real-session-id')
    expect(runner.canResumeSession()).toBe(true)
    expect(runner.getState().sessionId).toBe('real-session-id')
  })

  it('allows --resume for existing sessions', async () => {
    const runner = new SessionRunner('known-id', {
      cwd: 'C:\\proj',
      existingSession: true
    })
    expect(runner.canResumeSession()).toBe(true)
    await runner.start({ resume: true, prompt: 'continue' })
    const args = spawnMock.mock.calls[0]?.[1] as string[]
    expect(args).toContain('--resume')
    expect(args).toContain('known-id')
  })

  it('setModel does not kill the process when the model is unchanged', async () => {
    const runner = new SessionRunner('temp', {
      cwd: 'C:\\proj',
      model: 'haiku',
      existingSession: false
    })
    await runner.start({ resume: false })
    expect(runner.isAlive()).toBe(true)
    await runner.setModel('haiku')
    expect(runner.isAlive()).toBe(true)
  })
})
