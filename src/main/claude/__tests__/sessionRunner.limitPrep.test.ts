import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_RESUME_SETTINGS, type ResumeSettings } from '../../../shared/resumeStrategy'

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
  })
  proc.killed = false
  proc.exitCode = null
  proc.pid = 4242
  return proc
}

let procs: FakeProcess[]

function sentPrompts(proc: FakeProcess): string[] {
  return proc.stdin.write.mock.calls
    .map((c) => {
      try {
        return JSON.parse(String(c[0]))
      } catch {
        return null
      }
    })
    .filter((o) => o?.type === 'user')
    .map((o) => String(o.message.content))
}

function emitJson(proc: FakeProcess, obj: unknown): void {
  proc.stdout.emit('data', JSON.stringify(obj) + '\n')
}

function assistantText(proc: FakeProcess, text: string): void {
  emitJson(proc, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
}

function result(proc: FakeProcess): void {
  emitJson(proc, { type: 'result', is_error: false, result: '', duration_ms: 5 })
}

function settings(patch: Partial<ResumeSettings>): ResumeSettings {
  return { ...DEFAULT_RESUME_SETTINGS, ...patch }
}

describe('SessionRunner limit preparation', () => {
  beforeEach(() => {
    procs = []
    spawnMock.mockReset()
    spawnMock.mockImplementation((cmd: string) => {
      if (cmd === 'taskkill') {
        const killer = new EventEmitter()
        queueMicrotask(() => killer.emit('close', 0))
        return killer
      }
      const proc = makeFakeProcess()
      procs.push(proc)
      return proc
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('captures the handoff note first, then compacts', async () => {
    const runner = new SessionRunner('sess', {
      cwd: 'C:\\proj',
      resumeSettings: () => settings({ handoffResume: true, autoCompact: true })
    })
    await runner.start({ resume: false })
    const proc = procs[0]!

    const notes: string[] = []
    runner.on('handoff', (n: string) => notes.push(n))

    expect(runner.prepareForLimit(1000)).toBe(true)

    // Handoff runs first — /compact would destroy the context it needs.
    const first = sentPrompts(proc)
    expect(first).toHaveLength(1)
    expect(first[0]).toContain('handoff note')

    assistantText(proc, 'Goal: ship the parser. Done: lexer. Next: wire tokens in src/parse.ts.')
    result(proc)

    expect(notes).toEqual(['Goal: ship the parser. Done: lexer. Next: wire tokens in src/parse.ts.'])
    expect(sentPrompts(proc)).toEqual([expect.stringContaining('handoff note'), '/compact'])
  })

  it('prepares once per usage window', async () => {
    const runner = new SessionRunner('sess', {
      cwd: 'C:\\proj',
      resumeSettings: () => settings({ autoCompact: true })
    })
    await runner.start({ resume: false })
    const proc = procs[0]!

    expect(runner.prepareForLimit(1000)).toBe(true)
    expect(runner.prepareForLimit(1000)).toBe(false)
    expect(sentPrompts(proc)).toEqual(['/compact'])

    // A new window is a new budget.
    result(proc)
    expect(runner.prepareForLimit(2000)).toBe(true)
  })

  it('does nothing when both strategies are off', async () => {
    const runner = new SessionRunner('sess', { cwd: 'C:\\proj' })
    await runner.start({ resume: false })
    expect(runner.prepareForLimit(1000)).toBe(false)
    expect(sentPrompts(procs[0]!)).toEqual([])
  })

  it('resumes into a fresh session from the handoff note instead of --resume', async () => {
    vi.useFakeTimers()
    const runner = new SessionRunner('sess', {
      cwd: 'C:\\proj',
      autoResume: true,
      existingSession: true,
      resumeSettings: () => settings({ handoffResume: true }),
      getHandoff: () => 'Done: lexer. Next: wire tokens in src/parse.ts.'
    })

    const consumed = vi.fn()
    runner.on('handoff-consumed', consumed)

    runner.armSessionLimitPause(Date.now() - 1000)
    await vi.advanceTimersByTimeAsync(5000)

    const args = spawnMock.mock.calls.at(-1)?.[1] as string[]
    expect(args).not.toContain('--resume')

    await vi.advanceTimersByTimeAsync(600)
    const prompt = sentPrompts(procs.at(-1)!)[0] ?? ''
    expect(prompt).toContain('Next: wire tokens in src/parse.ts.')
    expect(prompt).toContain('fresh session')
    expect(consumed).toHaveBeenCalled()
  })

  it('skips auto-resume when the task is judged finished', async () => {
    vi.useFakeTimers()
    const runner = new SessionRunner('sess', {
      cwd: 'C:\\proj',
      autoResume: true,
      existingSession: true,
      checkAutoResume: async () => ({ resume: false, reason: 'The task looks finished.' })
    })

    const messages: string[] = []
    runner.on('message', (m: { text: string }) => messages.push(m.text))

    runner.armSessionLimitPause(Date.now() - 1000)
    await vi.advanceTimersByTimeAsync(5000)

    expect(spawnMock).not.toHaveBeenCalled()
    expect(runner.getState().status).toBe('idle')
    expect(messages.some((t) => t.includes('The task looks finished.'))).toBe(true)
  })
})
