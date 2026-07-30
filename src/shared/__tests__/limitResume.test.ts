import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import {
  isSessionLimitMessage,
  parseResetFromLimitText,
  transcriptHasSessionLimit,
  lastAssistantMessage
} from '../sessionLimit'
import {
  computeResumeAtMs,
  looksLikeFiveHourFallback,
  makeResumeBufferMs,
  parseUsageResetsAtMs,
  pickFutureResetMs,
  resolveLimitResetMs,
  shouldReplaceResumeAt,
  FALLBACK_WINDOW_MS,
  BUFFER_MIN_MS,
  ALREADY_RESET_RESUME_DELAY_MS,
  isResetInPast
} from '../limitResume'

describe('sessionLimit', () => {
  it('detects session limit copy variants', () => {
    expect(isSessionLimitMessage("You've hit your session limit · resets 8:10pm")).toBe(true)
    expect(isSessionLimitMessage('You have hit your session limit')).toBe(true)
    expect(isSessionLimitMessage("You've hit your usage limit")).toBe(true)
    expect(isSessionLimitMessage('Working on your task…')).toBe(false)
    expect(isSessionLimitMessage('')).toBe(false)
    expect(isSessionLimitMessage(null)).toBe(false)
  })

  it('parses resets clock from Claude message', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-30T16:43:00+03:00'))

    const ms = parseResetFromLimitText(
      "You've hit your session limit · resets 8:10pm (Europe/Moscow)"
    )
    expect(ms).not.toBeNull()
    const d = new Date(ms!)
    expect(d.getHours()).toBe(20)
    expect(d.getMinutes()).toBe(10)

    vi.useRealTimers()
  })

  it('parses am/pm without minutes and try-again phrasing', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-30T10:00:00'))

    expect(new Date(parseResetFromLimitText('limit resets 3pm')!).getHours()).toBe(15)
    expect(new Date(parseResetFromLimitText('try again at 4:05pm')!).getHours()).toBe(16)
    expect(parseResetFromLimitText('no reset time here')).toBeNull()

    vi.useRealTimers()
  })

  it('rolls clock to next day when already past', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-30T21:00:00'))
    const ms = parseResetFromLimitText('resets 8:10pm')
    expect(ms).not.toBeNull()
    expect(new Date(ms!).getDate()).toBe(31)
    vi.useRealTimers()
  })

  it('finds last assistant message for transcript checks', () => {
    const messages = [
      { role: 'user', text: 'hi' },
      { role: 'assistant', text: 'hello' },
      { role: 'user', text: 'continue' },
      { role: 'assistant', text: "You've hit your session limit · resets 8:10pm" }
    ]
    expect(lastAssistantMessage(messages)?.text).toMatch(/session limit/)
    expect(transcriptHasSessionLimit(messages)).toBe(true)
    expect(transcriptHasSessionLimit([{ role: 'assistant', text: 'ok' }])).toBe(false)
  })
})

describe('limitResume timing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-30T16:00:00.000Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('computes resume with known reset + buffer', () => {
    const now = Date.now()
    const reset = now + 2 * 60 * 60 * 1000
    expect(computeResumeAtMs(reset, now, 90_000)).toBe(reset + 90_000)
  })

  it('falls back to 5h when reset unknown', () => {
    const now = Date.now()
    expect(computeResumeAtMs(null, now, 90_000)).toBe(now + FALLBACK_WINDOW_MS + 90_000)
    expect(computeResumeAtMs(now - 1000, now, 90_000)).toBe(now + FALLBACK_WINDOW_MS + 90_000)
  })

  it('detects 5h fallback timers via remaining-wait band', () => {
    const now = Date.now()
    const fallbackAt = now + FALLBACK_WINDOW_MS + BUFFER_MIN_MS
    expect(looksLikeFiveHourFallback(fallbackAt, now)).toBe(true)
    // After enough drift the remaining-wait heuristic alone is insufficient —
    // callers must also keep resumeSource:'fallback' (covered in SessionRunner tests).
    expect(looksLikeFiveHourFallback(fallbackAt, now + 20 * 60 * 1000)).toBe(false)
    expect(looksLikeFiveHourFallback(now + 30 * 60 * 1000, now)).toBe(false)
    expect(looksLikeFiveHourFallback(now + 2 * 60 * 60 * 1000, now)).toBe(false)
  })

  it('always replaces fallback / unknown source with OAuth time', () => {
    const now = Date.now()
    const fallback = now + FALLBACK_WINDOW_MS + BUFFER_MIN_MS
    const oauth = now + 2 * 60 * 60 * 1000 + BUFFER_MIN_MS
    expect(shouldReplaceResumeAt(fallback, oauth, now, 'fallback')).toBe(true)
    expect(shouldReplaceResumeAt(fallback, oauth, now, null)).toBe(true)
    expect(shouldReplaceResumeAt(oauth, oauth + 30_000, now, 'oauth')).toBe(false)
    expect(shouldReplaceResumeAt(oauth, oauth + 180_000, now, 'oauth')).toBe(true)
  })

  it('prefers oauth over message clock', () => {
    const now = Date.now()
    const oauth = now + 3_600_000
    const text = now + 7_200_000
    expect(pickFutureResetMs(oauth, text, now)).toBe(oauth)
    expect(pickFutureResetMs(null, text, now)).toBe(text)
    expect(pickFutureResetMs(now - 1, now - 1, now)).toBeNull()
  })

  it('parses usage snapshot reset', () => {
    const now = Date.now()
    const iso = new Date(now + 2 * 60 * 60 * 1000).toISOString()
    expect(parseUsageResetsAtMs({ fiveHour: { resetsAt: iso } }, now)).toBe(Date.parse(iso))
    expect(parseUsageResetsAtMs({ fiveHour: { resetsAt: null } }, now)).toBeNull()
    expect(parseUsageResetsAtMs(null, now)).toBeNull()
    expect(
      parseUsageResetsAtMs({ fiveHour: { resetsAt: new Date(now - 1000).toISOString() } }, now)
    ).toBeNull()
  })

  it('resolveLimitResetMs prefers explicit then oauth then text', () => {
    const now = Date.now()
    const oauth = now + 2 * 3600_000
    const text = now + 4 * 3600_000
    const explicit = now + 1 * 3600_000
    expect(resolveLimitResetMs({ explicitResetsAtMs: explicit, oauthResetsAtMs: oauth, textResetsAtMs: text, nowMs: now })).toEqual({
      resetsAtMs: explicit,
      source: 'manual'
    })
    expect(resolveLimitResetMs({ oauthResetsAtMs: oauth, textResetsAtMs: text, nowMs: now })).toEqual({
      resetsAtMs: oauth,
      source: 'oauth'
    })
    expect(resolveLimitResetMs({ textResetsAtMs: text, nowMs: now })).toEqual({
      resetsAtMs: text,
      source: 'text'
    })
    expect(resolveLimitResetMs({ nowMs: now })).toEqual({
      resetsAtMs: null,
      source: 'fallback'
    })
  })

  it('buffer stays in 90–120s', () => {
    expect(makeResumeBufferMs(() => 0)).toBe(BUFFER_MIN_MS)
    expect(makeResumeBufferMs(() => 0.999)).toBe(BUFFER_MIN_MS + Math.floor(0.999 * 30_000))
    expect(makeResumeBufferMs(() => 1)).toBeLessThanOrEqual(BUFFER_MIN_MS + 30_000)
  })

  it('flags past resets', () => {
    const now = Date.now()
    expect(isResetInPast(now - 1, now)).toBe(true)
    expect(isResetInPast(now + 1, now)).toBe(false)
    expect(isResetInPast(null, now)).toBe(false)
    expect(ALREADY_RESET_RESUME_DELAY_MS).toBe(2_000)
  })
})
