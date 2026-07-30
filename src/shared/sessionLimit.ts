/** Detect Claude's session / 5-hour limit messages in transcripts and streams. */

export function isSessionLimitMessage(text: string | null | undefined): boolean {
  if (!text) return false
  const t = text.trim()
  return (
    /^you'?ve hit your session limit/i.test(t) ||
    /^you have hit your session limit/i.test(t) ||
    /^you'?ve hit your (?:usage )?limit/i.test(t) ||
    /^you have hit your (?:usage )?limit/i.test(t)
  )
}

/**
 * Parse reset clock from Claude copy, e.g.
 * "You've hit your session limit · resets 8:10pm (Europe/Moscow)"
 */
export function parseResetFromLimitText(text: string | null | undefined): number | null {
  if (!text) return null
  const resetMatch =
    text.match(/resets?\s+(?:at\s+)?(\d{1,2}:\d{2}\s*(?:am|pm)?)/i) ||
    text.match(/resets?\s+(\d{1,2}\s*(?:am|pm))/i) ||
    text.match(/try again at\s+(\d{1,2}:\d{2}\s*(?:am|pm)?)/i)
  if (!resetMatch?.[1]) return null
  return parseClockToTimestamp(resetMatch[1])
}

/** Find the last assistant message in a chat list. */
export function lastAssistantMessage<T extends { role: string; text: string }>(
  messages: T[]
): T | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m?.role === 'assistant') return m
  }
  return null
}

export function transcriptHasSessionLimit(messages: { role: string; text: string }[]): boolean {
  const last = lastAssistantMessage(messages)
  return Boolean(last && isSessionLimitMessage(last.text))
}

function parseClockToTimestamp(clock: string): number | null {
  const cleaned = clock.trim().toLowerCase()
  const m = cleaned.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/)
  if (!m) return null
  let hour = Number(m[1])
  const minute = Number(m[2] ?? '0')
  const ampm = m[3]
  if (ampm === 'pm' && hour < 12) hour += 12
  if (ampm === 'am' && hour === 12) hour = 0

  const now = new Date()
  const target = new Date(now)
  target.setHours(hour, minute, 0, 0)
  if (target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1)
  }
  return target.getTime()
}
