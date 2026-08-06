import { mkdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { getUserDataDir } from '../shared/appPaths'
import {
  DEFAULT_RESUME_SETTINGS,
  normalizeResumeSettings,
  type ResumeSettings
} from '../shared/resumeStrategy'

/**
 * What the CLI remembers between launches.
 *
 * The GUI keeps model and mode per tab, restored from each session's transcript.
 * A terminal has no tabs: every `claude-manager` run in a fresh directory would
 * otherwise start back at the defaults, so the last explicit choice is kept here.
 */
export interface CliPreferences {
  model: string | null
  permissionMode: string | null
  fastMode: boolean
}

export const DEFAULT_CLI_PREFERENCES: CliPreferences = {
  model: null,
  permissionMode: null,
  fastMode: false
}

interface PersistedState {
  resume: ResumeSettings
  cli: CliPreferences
  /** sessionId → handoff note captured before the limit hit. */
  handoffs: Record<string, { summary: string; capturedAt: string }>
}

const MAX_HANDOFFS = 50

function normalizeCliPreferences(raw: unknown): CliPreferences {
  const o = (raw ?? {}) as Partial<Record<keyof CliPreferences, unknown>>
  return {
    model: typeof o.model === 'string' && o.model.trim() ? o.model.trim() : null,
    permissionMode:
      typeof o.permissionMode === 'string' && o.permissionMode.trim() ? o.permissionMode.trim() : null,
    fastMode: o.fastMode === true
  }
}

let state: PersistedState | null = null
/** mtime of the file the cache was built from — the GUI and CLI both write it. */
let loadedMtimeMs = -1

function filePath(): string {
  return join(getUserDataDir(), 'manager-settings.json')
}

function currentMtimeMs(path: string): number {
  try {
    return statSync(path).mtimeMs
  } catch {
    return -1
  }
}

/**
 * The GUI and the CLI run as separate processes against one file, so an in-memory
 * cache that never expires would let one silently ignore the other's settings.
 * Re-read whenever the file has changed since the cache was built.
 */
function load(): PersistedState {
  const path = filePath()
  const mtime = currentMtimeMs(path)
  if (state && mtime === loadedMtimeMs) return state

  const fallback: PersistedState = {
    resume: { ...DEFAULT_RESUME_SETTINGS },
    cli: { ...DEFAULT_CLI_PREFERENCES },
    handoffs: {}
  }
  loadedMtimeMs = mtime
  try {
    if (mtime < 0) {
      state = fallback
      return state
    }
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<PersistedState>
    state = {
      resume: normalizeResumeSettings(raw.resume),
      cli: normalizeCliPreferences(raw.cli),
      handoffs:
        raw.handoffs && typeof raw.handoffs === 'object' ? (raw.handoffs as PersistedState['handoffs']) : {}
    }
  } catch {
    // A corrupt file must not take the app down — fall back to defaults.
    state = fallback
  }
  return state
}

function persist(): void {
  if (!state) return
  try {
    const path = filePath()
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(state, null, 2), 'utf8')
    loadedMtimeMs = currentMtimeMs(path)
  } catch {
    // Settings are a convenience; failing to write must not break the session.
  }
}

export function getSettingsFilePath(): string {
  return filePath()
}

export function getResumeSettings(): ResumeSettings {
  return { ...load().resume }
}

export function setResumeSettings(patch: Partial<ResumeSettings>): ResumeSettings {
  const current = load()
  current.resume = normalizeResumeSettings({ ...current.resume, ...patch })
  persist()
  return { ...current.resume }
}

export function getCliPreferences(): CliPreferences {
  return { ...load().cli }
}

export function setCliPreferences(patch: Partial<CliPreferences>): CliPreferences {
  const current = load()
  current.cli = normalizeCliPreferences({ ...current.cli, ...patch })
  persist()
  return { ...current.cli }
}

export function getHandoff(sessionId: string): string | null {
  return load().handoffs[sessionId]?.summary ?? null
}

export function saveHandoff(sessionId: string, summary: string): void {
  const trimmed = summary.trim()
  if (!trimmed) return
  const current = load()
  current.handoffs[sessionId] = { summary: trimmed, capturedAt: new Date().toISOString() }

  // Keep the newest notes only — this file is a cache, not an archive.
  const entries = Object.entries(current.handoffs)
  if (entries.length > MAX_HANDOFFS) {
    entries.sort((a, b) => Date.parse(b[1].capturedAt) - Date.parse(a[1].capturedAt))
    current.handoffs = Object.fromEntries(entries.slice(0, MAX_HANDOFFS))
  }
  persist()
}

export function clearHandoff(sessionId: string): void {
  const current = load()
  if (!current.handoffs[sessionId]) return
  delete current.handoffs[sessionId]
  persist()
}
