/** Pure helpers for 5-hour limit pause + auto-resume timing. */

export const FALLBACK_WINDOW_MS = 5 * 60 * 60 * 1000
export const BUFFER_MIN_MS = 90_000
export const BUFFER_JITTER_MS = 30_000
export const REFINE_MIN_DIFF_MS = 120_000
export const FALLBACK_DETECT_TOLERANCE_MS = 5 * 60 * 1000
export const ALREADY_RESET_RESUME_DELAY_MS = 2_000
export const RESUME_RETRY_DELAY_MS = 60_000

export type ResumeSource = 'oauth' | 'text' | 'transcript' | 'fallback' | 'manual'

/** 90–120s safety buffer after the advertised reset. */
export function makeResumeBufferMs(random: () => number = Math.random): number {
  return BUFFER_MIN_MS + Math.floor(random() * BUFFER_JITTER_MS)
}

/**
 * Wall-clock moment when the session should auto-resume.
 * Unknown reset → fall back to a full 5-hour window from `nowMs`.
 */
export function computeResumeAtMs(
  resetsAtMs: number | null | undefined,
  nowMs: number,
  bufferMs: number
): number {
  const base =
    typeof resetsAtMs === 'number' && resetsAtMs > nowMs
      ? resetsAtMs
      : nowMs + FALLBACK_WINDOW_MS
  return base + bufferMs
}

/**
 * True when `prevResumeAtMs` looks like the coarse now+5h (+buffer) fallback.
 * Uses a wide window so detection still works minutes after the pause started.
 */
export function looksLikeFiveHourFallback(prevResumeAtMs: number, nowMs: number): boolean {
  // Ideal fallback landing zone relative to "now" drifts as time passes; measure
  // against the remaining wait instead: fallback leaves ~5h remaining (±buffer/tolerance).
  const remaining = prevResumeAtMs - nowMs
  const minRemaining = FALLBACK_WINDOW_MS - FALLBACK_DETECT_TOLERANCE_MS
  const maxRemaining =
    FALLBACK_WINDOW_MS + BUFFER_MIN_MS + BUFFER_JITTER_MS + FALLBACK_DETECT_TOLERANCE_MS
  return remaining >= minRemaining && remaining <= maxRemaining
}

/**
 * Whether a newly learned reset time should replace the current resume timer.
 * Always replace a 5h fallback / unknown source; otherwise only if the shift is meaningful.
 */
export function shouldReplaceResumeAt(
  prevResumeAtMs: number | null | undefined,
  nextResumeAtMs: number,
  nowMs: number,
  prevSource?: ResumeSource | null
): boolean {
  if (prevResumeAtMs == null || !Number.isFinite(prevResumeAtMs)) return true
  if (prevSource === 'fallback' || prevSource == null) return true
  if (looksLikeFiveHourFallback(prevResumeAtMs, nowMs)) return true
  return Math.abs(nextResumeAtMs - prevResumeAtMs) >= REFINE_MIN_DIFF_MS
}

/**
 * Prefer OAuth reset, then clock parsed from Claude's message.
 * Values in the past are ignored (caller handles "already reset").
 */
export function pickFutureResetMs(
  oauthResetsAtMs: number | null | undefined,
  textResetsAtMs: number | null | undefined,
  nowMs: number
): number | null {
  if (typeof oauthResetsAtMs === 'number' && oauthResetsAtMs > nowMs) return oauthResetsAtMs
  if (typeof textResetsAtMs === 'number' && textResetsAtMs > nowMs) return textResetsAtMs
  return null
}

export function isResetInPast(resetsAtMs: number | null | undefined, nowMs: number): boolean {
  return typeof resetsAtMs === 'number' && Number.isFinite(resetsAtMs) && resetsAtMs <= nowMs
}

/** Parse five_hour.resetsAt from a usage snapshot into epoch ms. */
export function parseUsageResetsAtMs(
  usage: { fiveHour?: { resetsAt?: string | null } | null } | null | undefined,
  nowMs: number = Date.now()
): number | null {
  const iso = usage?.fiveHour?.resetsAt
  if (!iso) return null
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed) || parsed <= nowMs) return null
  return parsed
}

/**
 * Resolve the best known reset time for entering/refining a limit pause.
 * Priority: explicit info → OAuth usage → text clock.
 */
export function resolveLimitResetMs(opts: {
  explicitResetsAtMs?: number | null
  oauthResetsAtMs?: number | null
  textResetsAtMs?: number | null
  nowMs: number
}): { resetsAtMs: number | null; source: ResumeSource } {
  const { nowMs } = opts
  if (typeof opts.explicitResetsAtMs === 'number' && opts.explicitResetsAtMs > nowMs) {
    return { resetsAtMs: opts.explicitResetsAtMs, source: 'manual' }
  }
  const picked = pickFutureResetMs(opts.oauthResetsAtMs ?? null, opts.textResetsAtMs ?? null, nowMs)
  if (picked != null) {
    if (opts.oauthResetsAtMs != null && picked === opts.oauthResetsAtMs) {
      return { resetsAtMs: picked, source: 'oauth' }
    }
    return { resetsAtMs: picked, source: 'text' }
  }
  return { resetsAtMs: null, source: 'fallback' }
}
