/** Claude Code model catalog — aliases always resolve to the latest available version. */

export type ModelOption = {
  value: string
  /** Primary row label, e.g. "Opus 5" */
  label: string
  /** Optional pill badge (e.g. usage credits warning) */
  badge?: string
  /** Keyboard hint shown on the right */
  shortcut?: string
  /** Shown under More models */
  more?: boolean
}

/** Permission modes accepted by `claude --permission-mode`, in picker order. */
export const PERMISSION_MODES: { value: string; label: string; description: string }[] = [
  { value: 'acceptEdits', label: 'acceptEdits', description: 'Auto-accept file edits, ask for the rest' },
  { value: 'auto', label: 'auto', description: 'Let Claude decide when to ask' },
  { value: 'plan', label: 'plan', description: 'Plan only — no edits or commands' },
  { value: 'manual', label: 'manual', description: 'Ask before every tool' },
  { value: 'dontAsk', label: 'dontAsk', description: 'Never ask; skip anything that needs approval' },
  { value: 'bypassPermissions', label: 'bypassPermissions', description: 'Run everything without asking' }
]

export const DEFAULT_PERMISSION_MODE = 'acceptEdits'

/** Main list — mirrors Claude's model picker. Values are CLI aliases/names. */
export const PRIMARY_MODELS: ModelOption[] = [
  {
    value: '',
    label: 'Opus 5 · Default',
    shortcut: undefined
  },
  {
    value: 'fable',
    label: 'Fable 5',
    badge: 'Requires usage credits',
    shortcut: '1'
  },
  {
    value: 'opus',
    label: 'Opus 5',
    shortcut: '2'
  },
  {
    value: 'sonnet',
    label: 'Sonnet 5',
    shortcut: '3'
  },
  {
    value: 'haiku',
    label: 'Haiku 4.5',
    shortcut: '4'
  }
]

/** Older / niche options — kept out of the main list. */
export const MORE_MODELS: ModelOption[] = [
  { value: 'best', label: 'Best (Fable or latest Opus)', more: true },
  { value: 'opus[1m]', label: 'Opus 5 · 1M context', more: true },
  { value: 'sonnet[1m]', label: 'Sonnet · 1M context', more: true },
  { value: 'opusplan', label: 'Opus Plan', more: true },
  { value: 'claude-opus-4-6', label: 'Opus 4.6', more: true },
  { value: 'claude-opus-4-5', label: 'Opus 4.5', more: true },
  { value: 'claude-opus-4-1', label: 'Opus 4.1', more: true },
  { value: 'claude-sonnet-4-5', label: 'Sonnet 4.5', more: true },
  { value: 'claude-sonnet-4-0', label: 'Sonnet 4', more: true },
  { value: 'claude-haiku-4-5', label: 'Haiku 4.5 (pinned)', more: true }
]

export const ALL_MODELS: ModelOption[] = [...PRIMARY_MODELS, ...MORE_MODELS]

export function findModelOption(value: string | null | undefined): ModelOption | undefined {
  const v = value ?? ''
  return ALL_MODELS.find((m) => m.value === v)
}

/** Compact label for the toolbar pill. */
export function modelPillLabel(value: string | null | undefined): string {
  const v = value ?? ''
  if (!v || v.toLowerCase().includes('synthetic')) return 'Opus 5'
  const opt = findModelOption(v)
  if (opt) return opt.label.replace(/\s·\sDefault$/, '')
  // Transcript may have a full id — normalize for display
  const lower = v.toLowerCase()
  if (lower.includes('fable')) return 'Fable 5'
  if (lower.includes('opus')) return 'Opus 5'
  if (lower.includes('sonnet')) return 'Sonnet 5'
  if (lower.includes('haiku')) return 'Haiku 4.5'
  return v
}

/**
 * Map a transcript / runtime model id to a picker value.
 * Family aliases (opus/sonnet/…) always mean “latest”, so old full ids collapse to the alias.
 */
export function normalizeModelId(raw: string | null | undefined): string | null {
  if (!raw) return null
  const lower = raw.toLowerCase().trim()
  if (!lower || lower === 'default') return null
  if (lower === '<synthetic>' || lower === 'synthetic' || lower.includes('synthetic')) return null
  if (lower === 'null' || lower === 'undefined') return null

  const exact = ALL_MODELS.find((m) => m.value.toLowerCase() === lower)
  if (exact) return exact.value || null

  if (lower === 'opus' || lower.startsWith('opus[') || lower.includes('opus')) {
    if (lower.includes('[1m]') || lower.endsWith('[1m]')) return 'opus[1m]'
    if (lower.includes('opusplan') || lower === 'opusplan') return 'opusplan'
    // Prefer latest alias over pinning an old full id
    if (/claude-opus-4/.test(lower)) return 'opus'
    if (/claude-opus-5|opus-5/.test(lower)) return 'opus'
    return 'opus'
  }
  if (lower.includes('fable')) return 'fable'
  if (lower.includes('sonnet')) {
    if (lower.includes('[1m]')) return 'sonnet[1m]'
    if (/claude-sonnet-4/.test(lower) && !/sonnet-5|sonnet 5/.test(lower)) {
      // Keep older sonnet pins in More models when recognizable
      const pin = MORE_MODELS.find((m) => m.value.toLowerCase() === lower)
      return pin?.value ?? 'sonnet'
    }
    return 'sonnet'
  }
  if (lower.includes('haiku')) return 'haiku'
  if (lower === 'best') return 'best'
  return raw
}
