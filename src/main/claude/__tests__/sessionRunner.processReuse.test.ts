import { EventEmitter } from 'events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../finder', () => ({
  findClaudeExecutable: vi.fn(async () => 'C:\\fake\\claude.exe'),
  claudeSupportsFlag: vi.fn(async () => true)
}))

vi.mock('../usageService', () => ({
  getCachedClaudeUsage: vi.fn(() => null),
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

type FakeProcess = EventEmitter & {
  stdout: EventEmitter & { setEncoding: ReturnType<typeof vi.fn> }
  stderr: EventEmitter & { setEncoding: ReturnType<typeof vi.fn> }
  stdin: { write: ReturnType<typeof vi.fn>; writable: boolean; end: ReturnType<typeof vi.fn> }
  kill: ReturnType<typeof vi.fn>
  killed: boolean
  exitCode: number | null
  pid: number
}

function makeFakeProcess(): FakeProcess {
  const proc = new EventEmitter() as FakeProcess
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

/** taskkill (win32 stopProcess path) must settle immediately or stopProcess waits 2s. */
function makeInstantKiller(): EventEmitter {
  const killer = new EventEmitter()
  queueMicrotask(() => killer.emit('close', 0))
  return killer
}

function emit(proc: FakeProcess, obj: unknown): void {
  proc.stdout.emit('data', JSON.stringify(obj) + '\n')
}

function resultLine(): Record<string, unknown> {
  return { type: 'result', is_error: false, result: 'done', duration_ms: 10 }
}

describe('SessionRunner process reuse (token cost)', () => {
  let claudeProcs: FakeProcess[]

  beforeEach(() => {
    claudeProcs = []
    spawnMock.mockReset()
    spawnMock.mockImplementation((cmd: string) => {
      if (cmd === 'taskkill') return makeInstantKiller()
      const proc = makeFakeProcess()
      claudeProcs.push(proc)
      return proc
    })
  })

  it('defers a model change until the running turn finishes', async () => {
    const runner = new SessionRunner('sess', { cwd: 'C:\\proj', model: 'sonnet' })
    await runner.start({ resume: false })
    const proc = claudeProcs[0]!

    runner.sendPrompt('do the thing')
    expect(runner.getState().status).toBe('running')

    // Mid-turn model switch must not throw away the turn already being billed.
    await runner.setModel('opus')
    expect(runner.isAlive()).toBe(true)
    expect(runner.getState().status).toBe('running')

    // Once the turn ends the process is recycled so the next spawn uses the new model.
    emit(proc, resultLine())
    await vi.waitFor(() => expect(runner.isAlive()).toBe(false))

    await runner.start({ resume: true })
    const args = spawnMock.mock.calls.at(-1)?.[1] as string[]
    expect(args[args.indexOf('--model') + 1]).toBe('opus')
  })

  it('recycles immediately when the model changes while idle', async () => {
    const runner = new SessionRunner('sess', { cwd: 'C:\\proj', model: 'sonnet' })
    await runner.start({ resume: false })
    expect(runner.isAlive()).toBe(true)

    await runner.setModel('haiku')
    expect(runner.isAlive()).toBe(false)
  })

  it('keeps the process alive when Stop is honoured by the CLI', async () => {
    const runner = new SessionRunner('sess', { cwd: 'C:\\proj' })
    await runner.start({ resume: false })
    const proc = claudeProcs[0]!

    // The CLI answers an interrupt by ending the turn with a result.
    proc.stdin.write.mockImplementation((payload: string) => {
      if (payload.includes('"interrupt"')) queueMicrotask(() => emit(proc, resultLine()))
      return true
    })

    runner.sendPrompt('long task')
    await runner.cancelTurn()

    expect(runner.isAlive()).toBe(true)
    expect(proc.kill).not.toHaveBeenCalled()
    expect(runner.getState().status).toBe('idle')

    // The warm process is reused — no cold `--resume` respawn.
    const spawnsBefore = spawnMock.mock.calls.length
    runner.sendPrompt('next')
    expect(spawnMock.mock.calls.length).toBe(spawnsBefore)
    expect(runner.getState().status).toBe('running')
  })

  it('streams tool calls with their command and result, without duplicate labels', async () => {
    const runner = new SessionRunner('sess', { cwd: 'C:\\proj' })
    await runner.start({ resume: false })
    const proc = claudeProcs[0]!

    const tools: { toolName?: string; text: string; tool?: Record<string, unknown> }[] = []
    const results: { toolUseId: string; output: string; isError: boolean }[] = []
    runner.on('tool', (m) => tools.push(m))
    runner.on('tool-result', (r) => results.push(r))

    emit(proc, {
      type: 'assistant',
      uuid: 'a1',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'Bash',
            input: { command: 'npm test' }
          }
        ]
      }
    })
    emit(proc, {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '73 passed' }]
      }
    })

    expect(tools).toHaveLength(1)
    expect(tools[0]!.tool).toMatchObject({
      name: 'Bash',
      toolUseId: 'toolu_1',
      summary: 'npm test',
      format: 'bash'
    })
    // Previously both the body and the label read "Used Bash".
    expect(tools[0]!.text).toBe('')
    expect(results).toEqual([{ toolUseId: 'toolu_1', output: '73 passed', isError: false }])
  })

  it('signals an expired CLI login so the UI can offer re-login immediately', async () => {
    const runner = new SessionRunner('sess', { cwd: 'C:\\proj' })
    await runner.start({ resume: false })
    const proc = claudeProcs[0]!

    const failures: string[] = []
    const oks: unknown[] = []
    runner.on('auth-failed', (m: string) => failures.push(m))
    runner.on('auth-ok', () => oks.push(1))

    runner.sendPrompt('hi')
    emit(proc, {
      type: 'result',
      is_error: true,
      result: 'Failed to authenticate: OAuth session expired and could not be refreshed'
    })

    expect(failures).toEqual([
      'Failed to authenticate: OAuth session expired and could not be refreshed'
    ])
    expect(oks).toHaveLength(0)

    // A clean turn afterwards proves the credentials work again.
    runner.sendPrompt('hi again')
    emit(proc, resultLine())
    expect(oks).toHaveLength(1)
  })

  it('does not report an auth problem for ordinary errors', async () => {
    const runner = new SessionRunner('sess', { cwd: 'C:\\proj' })
    await runner.start({ resume: false })
    const proc = claudeProcs[0]!

    const failures: string[] = []
    runner.on('auth-failed', (m: string) => failures.push(m))

    runner.sendPrompt('hi')
    emit(proc, { type: 'result', is_error: true, result: 'Tool execution failed: ENOENT' })

    expect(failures).toEqual([])
  })

  it('falls back to killing the process when the interrupt is ignored', async () => {
    vi.useFakeTimers()
    try {
      const runner = new SessionRunner('sess', { cwd: 'C:\\proj' })
      await runner.start({ resume: false })
      runner.sendPrompt('long task')

      const cancelled = runner.cancelTurn()
      await vi.advanceTimersByTimeAsync(6000)
      await cancelled

      expect(runner.isAlive()).toBe(false)
      expect(runner.getState().status).toBe('idle')
    } finally {
      vi.useRealTimers()
    }
  })
})
