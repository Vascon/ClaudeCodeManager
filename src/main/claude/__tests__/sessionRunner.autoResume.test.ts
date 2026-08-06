import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ALREADY_RESET_RESUME_DELAY_MS,
  BUFFER_MIN_MS,
  FALLBACK_WINDOW_MS,
  RESUME_RETRY_DELAY_MS
} from '../../../shared/limitResume'

const getCachedClaudeUsage = vi.fn()
const getClaudeUsage = vi.fn()

vi.mock('../finder', () => ({
  findClaudeExecutable: vi.fn(async () => 'C:\\fake\\claude.exe'),
  claudeSupportsFlag: vi.fn(async () => true)
}))

vi.mock('../usageService', () => ({
  getCachedClaudeUsage: (...args: unknown[]) => getCachedClaudeUsage(...args),
  getClaudeUsage: (...args: unknown[]) => getClaudeUsage(...args)
}))

const spawnMock = vi.fn()
vi.mock('child_process', () => ({
  spawn: (...args: unknown[]) => spawnMock(...args)
}))

import { SessionRunner } from '../sessionRunner'

function makeFakeProcess() {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter
    stderr: EventEmitter
    stdin: { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }
    kill: ReturnType<typeof vi.fn>
  }
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.stdin = { write: vi.fn(), end: vi.fn() }
  proc.kill = vi.fn()
  return proc
}

function usageSnap(resetsAtMs: number | null, utilization = 100) {
  return {
    available: true as const,
    reason: null,
    subscriptionType: 'pro',
    fiveHour: resetsAtMs
      ? { utilization, resetsAt: new Date(resetsAtMs).toISOString() }
      : null,
    sevenDay: null,
    sevenDaySonnet: null,
    fetchedAt: new Date().toISOString()
  }
}

describe('SessionRunner auto-resume', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-30T16:00:00.000Z'))
    vi.spyOn(Math, 'random').mockReturnValue(0) // buffer = 90s
    spawnMock.mockReset()
    spawnMock.mockImplementation(() => makeFakeProcess())
    getCachedClaudeUsage.mockReset()
    getClaudeUsage.mockReset()
    getCachedClaudeUsage.mockReturnValue(null)
    getClaudeUsage.mockResolvedValue(usageSnap(null))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('arms pause with future reset and schedules auto-resume', async () => {
    const runner = new SessionRunner('sess-1', { cwd: 'C:\\proj', autoResume: true })
    const startSpy = vi.spyOn(runner, 'start').mockResolvedValue(undefined)

    const resetAt = Date.now() + 10 * 60 * 1000
    runner.armSessionLimitPause(resetAt)

    const state = runner.getState()
    expect(state.status).toBe('paused_limit')
    expect(state.autoResume).toBe(true)
    expect(Date.parse(state.resumeAt!)).toBe(resetAt + BUFFER_MIN_MS)

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000 + BUFFER_MIN_MS)
    expect(startSpy).toHaveBeenCalledWith({ resume: true, isLimitResume: true })
    await runner.stop()
  })

  it('does not schedule timer when auto-resume is off', async () => {
    const runner = new SessionRunner('sess-2', { cwd: 'C:\\proj', autoResume: false })
    const startSpy = vi.spyOn(runner, 'start').mockResolvedValue(undefined)

    const resetAt = Date.now() + 10 * 60 * 1000
    runner.armSessionLimitPause(resetAt)
    expect(runner.getState().status).toBe('paused_limit')
    expect(runner.getState().resumeAt).toBeTruthy()

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000 + BUFFER_MIN_MS + 5_000)
    expect(startSpy).not.toHaveBeenCalled()
    await runner.stop()
  })

  it('resumes shortly when limit already reset and auto-resume is on', async () => {
    const runner = new SessionRunner('sess-3', { cwd: 'C:\\proj', autoResume: true })
    const startSpy = vi.spyOn(runner, 'start').mockResolvedValue(undefined)

    runner.armSessionLimitPause(Date.now() - 60_000)
    expect(Date.parse(runner.getState().resumeAt!)).toBe(Date.now() + ALREADY_RESET_RESUME_DELAY_MS)

    await vi.advanceTimersByTimeAsync(ALREADY_RESET_RESUME_DELAY_MS)
    expect(startSpy).toHaveBeenCalledTimes(1)
    await runner.stop()
  })

  it('marks ready-now instead of inventing 5h when reset passed and auto-resume off', async () => {
    const runner = new SessionRunner('sess-4', { cwd: 'C:\\proj', autoResume: false })
    runner.armSessionLimitPause(Date.now() - 60_000)
    const state = runner.getState()
    expect(state.status).toBe('paused_limit')
    expect(Date.parse(state.resumeAt!)).toBe(Date.now())
    expect(Date.parse(state.resumeAt!)).toBeLessThan(Date.now() + 60_000)
    await runner.stop()
  })

  it('uses 5h fallback only when reset time is unknown', async () => {
    const runner = new SessionRunner('sess-5', { cwd: 'C:\\proj', autoResume: true })
    vi.spyOn(runner, 'start').mockResolvedValue(undefined)
    runner.armSessionLimitPause(null)
    expect(Date.parse(runner.getState().resumeAt!)).toBe(Date.now() + FALLBACK_WINDOW_MS + BUFFER_MIN_MS)
    await runner.stop()
  })

  it('uses cached OAuth reset instead of 5h when pausing without explicit time', async () => {
    const oauthReset = Date.now() + 2 * 60 * 60 * 1000 + 44 * 60 * 1000
    getCachedClaudeUsage.mockReturnValue(usageSnap(oauthReset))
    getClaudeUsage.mockResolvedValue(usageSnap(oauthReset))

    const runner = new SessionRunner('sess-oauth-cache', { cwd: 'C:\\proj', autoResume: false })
    runner.armSessionLimitPause(null)

    expect(Date.parse(runner.getState().resumeAt!)).toBe(oauthReset + BUFFER_MIN_MS)
    expect(runner.getState().rateLimit?.resetsAt).toBe(oauthReset)
    await runner.stop()
  })

  it('replaces 5h fallback with OAuth via syncResumeFromUsage (sidebar sync)', async () => {
    const runner = new SessionRunner('sess-sync', { cwd: 'C:\\proj', autoResume: false })
    runner.armSessionLimitPause(null)
    expect(Date.parse(runner.getState().resumeAt!)).toBe(Date.now() + FALLBACK_WINDOW_MS + BUFFER_MIN_MS)

    const oauthReset = Date.now() + 2 * 60 * 60 * 1000 + 44 * 60 * 1000
    runner.syncResumeFromUsage(usageSnap(oauthReset))

    expect(Date.parse(runner.getState().resumeAt!)).toBe(oauthReset + BUFFER_MIN_MS)
    // Remaining should be ~2h44m, not ~5h
    const remaining = Date.parse(runner.getState().resumeAt!) - Date.now()
    expect(remaining).toBeLessThan(3 * 60 * 60 * 1000)
    expect(remaining).toBeGreaterThan(2 * 60 * 60 * 1000)
    await runner.stop()
  })

  it('refineResumeFromUsage upgrades fallback after session-limit text', async () => {
    const oauthReset = Date.now() + 2 * 60 * 60 * 1000 + 44 * 60 * 1000
    getCachedClaudeUsage.mockReturnValue(null)
    getClaudeUsage.mockResolvedValue(usageSnap(oauthReset))

    const runner = new SessionRunner('sess-refine', { cwd: 'C:\\proj', autoResume: false })
    runner.armSessionLimitPause(null)
    expect(Date.parse(runner.getState().resumeAt!)).toBe(Date.now() + FALLBACK_WINDOW_MS + BUFFER_MIN_MS)

    await vi.waitFor(() => {
      expect(Date.parse(runner.getState().resumeAt!)).toBe(oauthReset + BUFFER_MIN_MS)
    })
    await runner.stop()
  })

  it('does not shorten an accurate OAuth timer with tiny jitter', async () => {
    const oauthReset = Date.now() + 2 * 60 * 60 * 1000
    getCachedClaudeUsage.mockReturnValue(usageSnap(oauthReset))
    const runner = new SessionRunner('sess-stable', { cwd: 'C:\\proj', autoResume: false })
    runner.armSessionLimitPause(oauthReset)
    const first = Date.parse(runner.getState().resumeAt!)

    runner.syncResumeFromUsage(usageSnap(oauthReset + 30_000))
    expect(Date.parse(runner.getState().resumeAt!)).toBe(first)
    await runner.stop()
  })

  it('cancels scheduled resume when auto-resume is turned off', async () => {
    const runner = new SessionRunner('sess-6', { cwd: 'C:\\proj', autoResume: true })
    const startSpy = vi.spyOn(runner, 'start').mockResolvedValue(undefined)

    runner.armSessionLimitPause(Date.now() + 5 * 60 * 1000)
    runner.setAutoResume(false)
    expect(runner.getState().autoResume).toBe(false)

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + BUFFER_MIN_MS + 5_000)
    expect(startSpy).not.toHaveBeenCalled()
    await runner.stop()
  })

  it('re-arms timer when auto-resume is turned back on while paused', async () => {
    const runner = new SessionRunner('sess-7', { cwd: 'C:\\proj', autoResume: false })
    const startSpy = vi.spyOn(runner, 'start').mockResolvedValue(undefined)

    const resetAt = Date.now() + 3 * 60 * 1000
    runner.armSessionLimitPause(resetAt)
    runner.setAutoResume(true)

    await vi.advanceTimersByTimeAsync(3 * 60 * 1000 + BUFFER_MIN_MS)
    expect(startSpy).toHaveBeenCalledWith({ resume: true, isLimitResume: true })
    await runner.stop()
  })

  it('replaces coarse 5h fallback with a precise reset time via re-arm', async () => {
    const runner = new SessionRunner('sess-8', { cwd: 'C:\\proj', autoResume: true })
    vi.spyOn(runner, 'start').mockResolvedValue(undefined)

    runner.armSessionLimitPause(null)
    expect(Date.parse(runner.getState().resumeAt!)).toBe(Date.now() + FALLBACK_WINDOW_MS + BUFFER_MIN_MS)

    const precise = Date.now() + 45 * 60 * 1000
    runner.armSessionLimitPause(precise)
    expect(Date.parse(runner.getState().resumeAt!)).toBe(precise + BUFFER_MIN_MS)
    await runner.stop()
  })

  it('still replaces fallback with OAuth after time has drifted', async () => {
    const runner = new SessionRunner('sess-drift', { cwd: 'C:\\proj', autoResume: false })
    runner.armSessionLimitPause(null)
    const fallbackAt = Date.parse(runner.getState().resumeAt!)

    await vi.advanceTimersByTimeAsync(12 * 60 * 1000)
    const oauthReset = Date.now() + 2 * 60 * 60 * 1000 + 44 * 60 * 1000
    runner.syncResumeFromUsage(usageSnap(oauthReset))

    expect(Date.parse(runner.getState().resumeAt!)).not.toBe(fallbackAt)
    expect(Date.parse(runner.getState().resumeAt!)).toBe(oauthReset + BUFFER_MIN_MS)
    await runner.stop()
  })

  it('retries after failed auto-resume instead of dying in error', async () => {
    const runner = new SessionRunner('sess-9', { cwd: 'C:\\proj', autoResume: true })
    const startSpy = vi
      .spyOn(runner, 'start')
      .mockRejectedValueOnce(new Error('CLI missing'))
      .mockResolvedValueOnce(undefined)

    runner.armSessionLimitPause(Date.now() + 1_000)
    await vi.advanceTimersByTimeAsync(1_000 + BUFFER_MIN_MS)

    expect(startSpy).toHaveBeenCalledTimes(1)
    expect(runner.getState().status).toBe('paused_limit')
    expect(runner.getState().thinkingLabel).toMatch(/retrying/)
    expect(Date.parse(runner.getState().resumeAt!)).toBe(Date.now() + RESUME_RETRY_DELAY_MS)

    await vi.advanceTimersByTimeAsync(RESUME_RETRY_DELAY_MS)
    expect(startSpy).toHaveBeenCalledTimes(2)
    await runner.stop()
  })

  it('blocks prompts while paused_limit', async () => {
    const runner = new SessionRunner('sess-10', { cwd: 'C:\\proj', autoResume: false })
    runner.armSessionLimitPause(Date.now() + 60_000)
    expect(() => runner.sendPrompt('hello')).toThrow(/paused until the usage limit resets/)
    await runner.stop()
  })

  it('prefers OAuth cache over transcript clock when both exist', async () => {
    const oauthReset = Date.now() + 2 * 60 * 60 * 1000
    const textReset = Date.now() + 4 * 60 * 60 * 1000
    getCachedClaudeUsage.mockReturnValue(usageSnap(oauthReset))
    const runner = new SessionRunner('sess-prefer', { cwd: 'C:\\proj', autoResume: false })
    runner.armSessionLimitPause(textReset)
    expect(Date.parse(runner.getState().resumeAt!)).toBe(oauthReset + BUFFER_MIN_MS)
    await runner.stop()
  })
})
