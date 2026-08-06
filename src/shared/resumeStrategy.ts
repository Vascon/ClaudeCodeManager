/**
 * Cost control around the 5-hour usage limit.
 *
 * Resuming a paused session always re-sends the whole transcript, and after a
 * multi-hour pause the prompt cache has expired, so it is billed at cache-write
 * price (1.25x) instead of cache-read (0.1x). Nothing can avoid that read — but
 * shrinking what has to be read, and skipping resumes nobody wants, can.
 *
 * Both strategies must run *before* the limit hits, while the cache is still warm
 * and quota still remains.
 */

export interface ResumeSettings {
  /** Send /compact once the 5h window crosses `prepareThreshold`. */
  autoCompact: boolean
  /** Capture a handoff note before the limit, then resume into a fresh session. */
  handoffResume: boolean
  /** Skip auto-resume when the transcript shows the task already finished. */
  skipWhenComplete: boolean
  /** Percent of the 5h window (0–100) at which preparation runs. */
  prepareThreshold: number
}

export const DEFAULT_RESUME_SETTINGS: ResumeSettings = {
  autoCompact: false,
  handoffResume: false,
  skipWhenComplete: true,
  prepareThreshold: 85
}

export const MIN_PREPARE_THRESHOLD = 50
export const MAX_PREPARE_THRESHOLD = 99

export function normalizeResumeSettings(raw: unknown): ResumeSettings {
  const o = (raw ?? {}) as Partial<Record<keyof ResumeSettings, unknown>>
  const threshold = Number(o.prepareThreshold)
  return {
    autoCompact: o.autoCompact === true,
    handoffResume: o.handoffResume === true,
    skipWhenComplete: o.skipWhenComplete !== false,
    prepareThreshold: Number.isFinite(threshold)
      ? Math.min(MAX_PREPARE_THRESHOLD, Math.max(MIN_PREPARE_THRESHOLD, Math.round(threshold)))
      : DEFAULT_RESUME_SETTINGS.prepareThreshold
  }
}

/** True once the window is used up enough that preparing is worth a turn. */
export function shouldPrepareForLimit(
  utilization: number | null | undefined,
  settings: ResumeSettings
): boolean {
  if (!settings.autoCompact && !settings.handoffResume) return false
  if (typeof utilization !== 'number' || !Number.isFinite(utilization)) return false
  return utilization >= settings.prepareThreshold
}

/** Asks Claude for a note good enough to continue with none of the conversation. */
export const HANDOFF_REQUEST_PROMPT = [
  'This session is about to pause on a usage limit and will continue in a FRESH session',
  'that has none of this conversation. Write the handoff note for that session.',
  '',
  'Cover, concretely: the goal; what is already done; what is left; the exact next step;',
  'the file paths involved; and any decision or constraint that would not be obvious to',
  'someone reading the code cold. Prefer specifics over summary — names, paths, commands.',
  '',
  'Output only the note. Do not do any other work in this turn.'
].join('\n')

export function buildHandoffResumePrompt(summary: string): string {
  return [
    'You are picking up work that a usage limit interrupted. This is a fresh session: the',
    'previous conversation is gone, but the working tree is on disk exactly as it was left.',
    '',
    'Handoff note from the previous session:',
    '---',
    summary.trim(),
    '---',
    '',
    'Check the current state on disk before trusting the note, then continue from the next',
    'step. Do not redo work the note says is already finished.'
  ].join('\n')
}

export type WorkState = 'complete' | 'in_progress' | 'unknown'

/**
 * Wording that reads as "this is finished".
 *
 * Cyrillic patterns use Unicode lookarounds, not `\b`: JS word boundaries are
 * ASCII-only, so `\bзадача` can never match.
 */
const COMPLETION_PATTERNS: RegExp[] = [
  /(?<!\p{L})(?:задача|работа|рефакторинг|миграция|всё|все)\s+(?:выполнен|завершен|завершён|сделан|готов)\p{L}*/iu,
  /(?<!\p{L})(?:готово|сделано|выполнено|завершено)(?!\p{L})/iu,
  /(?<!\p{L})все тесты\s+(?:проход|прошл|зелён|зелен)/iu,
  /\b(?:task|work|everything)\s+(?:is\s+)?(?:complete|completed|done|finished)\b/i,
  /^(?:done|completed|finished)\b/i,
  /\ball (?:tests|checks) pass/i
]

/** Wording that says more work is queued, which vetoes a completion match. */
const MORE_WORK_PATTERNS: RegExp[] = [
  /(?<!\p{L})(?:теперь|далее|затем|дальше)(?!\p{L})/iu,
  /(?<!\p{L})(?:осталось|остаётся|остается|продолж|приступ|перейд|следующ)/iu,
  /\bnext(?:\s+step|\s+I|,)/i,
  /\b(?:now|then)\s+I(?:'|’)?ll\b/i,
  /\blet me\b/i,
  /\bcontinu(?:e|ing)\b/i
]

interface TailMessage {
  role: string
  text: string
  toolName?: string
}

/**
 * Best-effort read of whether the interrupted session had actually finished.
 *
 * Deliberately conservative: only a clean completion statement returns 'complete'.
 * Anything ambiguous returns 'unknown' so the caller keeps resuming — dropping
 * real unfinished work is far worse than paying for one extra resume.
 */
export function classifyWorkState(
  messages: TailMessage[],
  isLimitNotice: (text: string) => boolean
): WorkState {
  // Walk back past the limit notice(s) to the last thing Claude actually did.
  let i = messages.length - 1
  while (i >= 0) {
    const m = messages[i]!
    if (m.role === 'assistant' && isLimitNotice(m.text)) {
      i--
      continue
    }
    break
  }
  if (i < 0) return 'unknown'

  const last = messages[i]!

  // Cut off mid-action, or the user's last message was never answered.
  if (last.role === 'tool' || last.toolName) return 'in_progress'
  if (last.role === 'user') return 'in_progress'
  if (last.role !== 'assistant') return 'unknown'

  const text = last.text.trim()
  if (!text) return 'unknown'

  // Judge the closing lines: a completion note lives at the end, not buried mid-turn.
  const tail = text.split(/\n+/).slice(-4).join('\n')
  const saysDone = COMPLETION_PATTERNS.some((re) => re.test(tail))
  if (!saysDone) return 'unknown'
  if (MORE_WORK_PATTERNS.some((re) => re.test(tail))) return 'unknown'
  return 'complete'
}

/** Whether auto-resume should fire for a session parked on a usage limit. */
export function shouldAutoResume(
  workState: WorkState,
  settings: ResumeSettings
): { resume: boolean; reason: string | null } {
  if (settings.skipWhenComplete && workState === 'complete') {
    return {
      resume: false,
      reason: 'The task looks finished — auto-resume skipped to avoid paying for a full context reload.'
    }
  }
  return { resume: true, reason: null }
}
