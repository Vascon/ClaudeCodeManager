import { randomUUID } from 'crypto'
import { EventEmitter } from 'events'
import type {
  ChatMessage,
  ClaudeSessionInfo,
  NewSessionRequest,
  PromptDecision,
  SendPromptRequest,
  SessionEvent,
  SessionRuntimeState
} from '../../shared/types'
import { discoverSessions, deleteSessionFiles } from './sessionDiscovery'
import { readTranscriptMessages } from './transcriptReader'
import { SessionRunner, isLocalSlashCommand } from './sessionRunner'
import { findClaudeExecutable } from './finder'
import { discoverSlashCommands } from './slashDiscovery'
import { getClaudeUsage } from './usageService'
import { getClaudeAuthStatus, startClaudeLogin } from './authService'
import {
  transcriptHasSessionLimit,
  lastAssistantMessage,
  parseResetFromLimitText,
  isSessionLimitMessage
} from '../../shared/sessionLimit'
import { pickFutureResetMs } from '../../shared/limitResume'
import {
  classifyWorkState,
  shouldAutoResume,
  shouldPrepareForLimit,
  type ResumeSettings
} from '../../shared/resumeStrategy'
import {
  clearHandoff,
  getHandoff,
  getResumeSettings,
  saveHandoff,
  setResumeSettings
} from '../settingsStore'

/** Interval the GUI renderer polls usage at; the CLI reuses it for its own poll. */
export const USAGE_POLL_INTERVAL_MS = 60_000

/**
 * Everything the manager can do, with no UI attached. Both front-ends — the
 * Electron window and the `claude-manager` CLI — drive this same object, so
 * session handling, limit pauses and auto-resume have exactly one implementation.
 *
 * Emits a single `session-event` carrying the {@link SessionEvent} union.
 */
/** Compare directories the way both platforms actually behave. */
function normalizeDirPath(raw: string | null | undefined): string {
  if (!raw) return ''
  const unified = raw.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

export class SessionManager extends EventEmitter {
  private runners = new Map<string, SessionRunner>()
  /** temp UUID → real Claude session id after system/init */
  private sessionAliases = new Map<string, string>()
  /** In-memory only — never persisted to disk */
  private autoResumeFlags = new Map<string, boolean>()
  private usageTimer: NodeJS.Timeout | null = null

  private broadcast(event: SessionEvent): void {
    this.emit('session-event', event)
  }

  /**
   * Keep pause countdowns and limit preparation running without a UI driving it.
   * The GUI gets this for free from the renderer's usage poll; the CLI has no
   * renderer, so it starts the same loop here.
   */
  startUsagePolling(intervalMs = USAGE_POLL_INTERVAL_MS): void {
    if (this.usageTimer) return
    const tick = (): void => {
      void this.getUsage().catch(() => undefined)
    }
    this.usageTimer = setInterval(tick, intervalMs)
    this.usageTimer.unref?.()
    tick()
  }

  stopUsagePolling(): void {
    if (!this.usageTimer) return
    clearInterval(this.usageTimer)
    this.usageTimer = null
  }

  private resolveSessionId(sessionId: string): string {
    return this.sessionAliases.get(sessionId) ?? sessionId
  }

  private getRunner(sessionId: string): SessionRunner | undefined {
    const resolved = this.resolveSessionId(sessionId)
    return this.runners.get(resolved) ?? this.runners.get(sessionId)
  }

  async listSessions(): Promise<ClaudeSessionInfo[]> {
    return discoverSessions()
  }

  /**
   * Sessions whose transcript was recorded in `cwd`, newest first. This is what
   * `claude --continue` / `--resume` pick from when run inside a project.
   */
  async listSessionsForCwd(cwd: string): Promise<ClaudeSessionInfo[]> {
    const target = normalizeDirPath(cwd)
    const all = await discoverSessions()
    return all.filter((s) => normalizeDirPath(s.cwd) === target)
  }

  async getTranscript(sessionId: string, transcriptPath: string): Promise<ChatMessage[]> {
    return readTranscriptMessages(transcriptPath)
  }

  async findClaude(): Promise<string | null> {
    return findClaudeExecutable()
  }

  async getAuthStatus() {
    return getClaudeAuthStatus()
  }

  async startClaudeLogin() {
    return startClaudeLogin()
  }

  async getUsage(force = false) {
    const snap = await getClaudeUsage(force)
    const settings = getResumeSettings()
    const windowResetAt = snap.fiveHour?.resetsAt ? Date.parse(snap.fiveHour.resetsAt) : null

    for (const runner of new Set(this.runners.values())) {
      // Keep pause countdowns aligned with the sidebar usage bars.
      if (runner.getState().status === 'paused_limit') {
        runner.syncResumeFromUsage(snap)
        continue
      }
      // Shrink the next resume while the cache is still warm and quota remains.
      if (shouldPrepareForLimit(snap.fiveHour?.utilization, settings)) {
        runner.prepareForLimit(Number.isFinite(windowResetAt) ? windowResetAt : null)
      }
    }
    return snap
  }

  getResumeSettings(): ResumeSettings {
    return getResumeSettings()
  }

  updateResumeSettings(patch: Partial<ResumeSettings>): ResumeSettings {
    return setResumeSettings(patch)
  }

  /**
   * Whether a paused session is worth resuming. Reads the transcript rather than
   * runtime state so it also works after an app restart.
   */
  private async decideAutoResume(
    sessionId: string
  ): Promise<{ resume: boolean; reason: string | null }> {
    const settings = getResumeSettings()
    if (!settings.skipWhenComplete) return { resume: true, reason: null }
    try {
      const resolved = this.resolveSessionId(sessionId)
      const sessions = await discoverSessions()
      const path = sessions.find((s) => s.sessionId === resolved)?.transcriptPath
      if (!path) return { resume: true, reason: null }
      const messages = await readTranscriptMessages(path)
      return shouldAutoResume(classifyWorkState(messages, isSessionLimitMessage), settings)
    } catch {
      // Never let a failed check silently drop unfinished work.
      return { resume: true, reason: null }
    }
  }

  listSlashCommands(cwd?: string) {
    return discoverSlashCommands(cwd)
  }

  getRuntime(sessionId: string): SessionRuntimeState | null {
    return this.getRunner(sessionId)?.getState() ?? null
  }

  async setAutoResume(sessionId: string, enabled: boolean): Promise<SessionRuntimeState> {
    const resolved = this.resolveSessionId(sessionId)
    this.autoResumeFlags.set(resolved, enabled)
    this.autoResumeFlags.set(sessionId, enabled)
    const runner = this.getRunner(sessionId) ?? this.ensureRunner(resolved)
    runner.setAutoResume(enabled)
    await this.armLimitPauseFromTranscript(resolved)
    return runner.getState()
  }

  async setModel(sessionId: string, model: string | null): Promise<SessionRuntimeState> {
    const runner = this.getRunner(sessionId) ?? this.ensureRunner(this.resolveSessionId(sessionId))
    await runner.setModel(model)
    return runner.getState()
  }

  setPermissionMode(sessionId: string, mode: string): SessionRuntimeState {
    const runner = this.getRunner(sessionId) ?? this.ensureRunner(this.resolveSessionId(sessionId))
    runner.setPermissionMode(mode)
    return runner.getState()
  }

  async setFastMode(sessionId: string, enabled: boolean): Promise<SessionRuntimeState> {
    const runner = this.getRunner(sessionId) ?? this.ensureRunner(this.resolveSessionId(sessionId))
    await runner.setFastMode(enabled)
    return runner.getState()
  }

  private ensureRunner(
    sessionId: string,
    cwd = process.cwd(),
    opts?: { existingSession?: boolean; model?: string; permissionMode?: string }
  ): SessionRunner {
    const existing = this.getRunner(sessionId)
    if (existing) return existing

    const resolved = this.resolveSessionId(sessionId)
    const runner = this.createRunner(resolved, {
      cwd,
      autoResume: this.autoResumeFlags.get(resolved) ?? false,
      existingSession: opts?.existingSession,
      model: opts?.model,
      permissionMode: opts?.permissionMode
    })
    this.runners.set(resolved, runner)
    return runner
  }

  async openSession(
    session: ClaudeSessionInfo,
    autoResume = false
  ): Promise<SessionRuntimeState> {
    const enabled = this.autoResumeFlags.get(session.sessionId) ?? autoResume
    this.autoResumeFlags.set(session.sessionId, enabled)

    let runner = this.getRunner(session.sessionId)
    if (!runner) {
      runner = this.createRunner(session.sessionId, {
        cwd: session.cwd,
        autoResume: enabled,
        model: session.lastModel ?? undefined,
        permissionMode: session.lastPermissionMode ?? 'acceptEdits',
        existingSession: true
      })
      this.runners.set(session.sessionId, runner)
    } else {
      // Only auto-resume is re-applied here. The transcript's model/mode describe the
      // past, not the user's current choice: re-applying them on every sidebar click
      // silently reverted an explicit model pick (e.g. back to Opus) and recycled the
      // live process, forcing the next prompt into a cold `--resume`.
      runner.setAutoResume(enabled)
      runner.setCwd(session.cwd)
    }

    await this.armLimitPauseFromTranscript(session.sessionId, session.transcriptPath)

    return runner.getState()
  }

  /**
   * When the last Claude message is a session-limit notice, enter paused_limit
   * and schedule auto-resume using the OAuth usage reset time when available.
   */
  private async armLimitPauseFromTranscript(
    sessionId: string,
    transcriptPath?: string
  ): Promise<void> {
    const runner = this.getRunner(sessionId)
    if (!runner) return

    let path = transcriptPath
    if (!path) {
      const sessions = await discoverSessions()
      path = sessions.find((s) => s.sessionId === this.resolveSessionId(sessionId))?.transcriptPath
    }
    if (!path) return

    const messages = await readTranscriptMessages(path)
    if (!transcriptHasSessionLimit(messages)) return

    let oauthMs: number | null = null
    try {
      const usage = await getClaudeUsage(true)
      if (usage.fiveHour?.resetsAt) {
        const parsed = Date.parse(usage.fiveHour.resetsAt)
        if (!Number.isNaN(parsed)) oauthMs = parsed
      }
    } catch {
      // ignore — try message clock next
    }

    const last = lastAssistantMessage(messages)
    const textMs = last ? parseResetFromLimitText(last.text) : null
    const resetsAtMs = pickFutureResetMs(oauthMs, textMs, Date.now()) ?? textMs ?? oauthMs

    runner.armSessionLimitPause(resetsAtMs)
  }

  async closeSession(sessionId: string): Promise<void> {
    const resolved = this.resolveSessionId(sessionId)
    const runner = this.getRunner(sessionId)
    if (runner) {
      await runner.stop()
    }
    this.runners.delete(resolved)
    this.runners.delete(sessionId)
    for (const [from, to] of [...this.sessionAliases.entries()]) {
      if (from === sessionId || to === resolved || to === sessionId) {
        this.sessionAliases.delete(from)
      }
    }
    this.autoResumeFlags.delete(sessionId)
    this.autoResumeFlags.delete(resolved)
  }

  async deleteSession(session: ClaudeSessionInfo): Promise<void> {
    const resolved = this.resolveSessionId(session.sessionId)
    await this.closeSession(session.sessionId)

    let toDelete: Pick<ClaudeSessionInfo, 'sessionId' | 'transcriptPath'> = {
      sessionId: resolved,
      transcriptPath: session.transcriptPath
    }

    if (!toDelete.transcriptPath) {
      try {
        const sessions = await discoverSessions()
        const found = sessions.find((s) => s.sessionId === resolved || s.sessionId === session.sessionId)
        if (found) {
          toDelete = { sessionId: found.sessionId, transcriptPath: found.transcriptPath }
        }
      } catch {
        // ignore discovery errors; still try agent sidecar delete below
      }
    }

    try {
      deleteSessionFiles(toDelete)
    } catch (e) {
      throw new Error(e instanceof Error ? e.message : String(e))
    }

    this.broadcast({ type: 'sessions-changed' })
  }

  async sendPrompt(req: SendPromptRequest): Promise<void> {
    let runner = this.getRunner(req.sessionId)
    if (!runner) {
      // Only treat as an existing Claude session when the id is already known to the manager
      // via openSession / remap. A brand-new orphan id must start without --resume.
      runner = this.createRunner(req.sessionId, {
        cwd: req.cwd || process.cwd(),
        autoResume: this.autoResumeFlags.get(this.resolveSessionId(req.sessionId)) ?? false,
        existingSession: false
      })
      this.runners.set(req.sessionId, runner)
    }

    const state = runner.getState()
    if (state.status === 'paused_limit') {
      throw new Error('Paused until usage limit resets')
    }

    if (isLocalSlashCommand(req.prompt)) {
      runner.sendPrompt(req.prompt)
      return
    }

    // Runners created by a settings toggle fall back to the Electron cwd — make sure
    // Claude actually spawns in the project folder (right CLAUDE.md, right files).
    if (req.cwd) runner.setCwd(req.cwd)

    if (!runner.isAlive()) {
      await runner.start({
        resume: runner.canResumeSession(),
        prompt: req.prompt
      })
    } else {
      runner.sendPrompt(req.prompt)
    }
  }

  async cancelTurn(sessionId: string): Promise<SessionRuntimeState | null> {
    const runner = this.getRunner(sessionId)
    if (!runner) return null
    await runner.cancelTurn()
    return runner.getState()
  }

  respondToPrompt(sessionId: string, decision: PromptDecision): SessionRuntimeState | null {
    const runner = this.getRunner(sessionId)
    if (!runner) return null
    runner.respondToPrompt(decision)
    return runner.getState()
  }

  async newSession(req: NewSessionRequest): Promise<SessionRuntimeState> {
    const tempId = randomUUID()
    const runner = this.createRunner(tempId, {
      cwd: req.cwd,
      permissionMode: req.permissionMode ?? 'acceptEdits',
      model: req.model,
      autoResume: false,
      existingSession: false
    })

    this.runners.set(tempId, runner)
    // Do not spawn Claude yet — the user sends the first prompt from the composer.
    this.broadcast({ type: 'runtime', state: runner.getState() })
    return runner.getState()
  }

  async dispose(): Promise<void> {
    this.stopUsagePolling()
    const unique = new Set(this.runners.values())
    for (const runner of unique) {
      await runner.stop()
    }
    this.runners.clear()
    this.sessionAliases.clear()
    this.autoResumeFlags.clear()
  }

  private createRunner(
    sessionId: string,
    opts: {
      cwd: string
      autoResume?: boolean
      permissionMode?: string
      model?: string
      existingSession?: boolean
    }
  ): SessionRunner {
    const runner: SessionRunner = new SessionRunner(sessionId, {
      cwd: opts.cwd,
      autoResume: opts.autoResume,
      permissionMode: opts.permissionMode,
      model: opts.model,
      existingSession: opts.existingSession,
      resumeSettings: () => getResumeSettings(),
      getHandoff: (): string | null => getHandoff(runner.getState().sessionId),
      checkAutoResume: () => this.decideAutoResume(runner.getState().sessionId)
    })

    // Handoff notes outlive the app process: the pause is hours long.
    runner.on('handoff', (summary: string) => {
      saveHandoff(runner.getState().sessionId, summary)
    })
    runner.on('handoff-consumed', () => {
      clearHandoff(runner.getState().sessionId)
    })

    // Every runner needs this, not just newSession(): whenever Claude binds a real
    // session id the manager must re-key it, otherwise the tab is orphaned and the
    // user re-sends prompts that already ran.
    runner.on('session-id', (realId: string, previous: string) => {
      if (realId === previous) return
      this.runners.delete(previous)
      this.runners.set(realId, runner)
      this.sessionAliases.set(previous, realId)

      const flag = this.autoResumeFlags.get(previous)
      if (flag !== undefined) {
        this.autoResumeFlags.delete(previous)
        this.autoResumeFlags.set(realId, flag)
      }

      this.broadcast({
        type: 'session-remapped',
        from: previous,
        to: realId,
        state: runner.getState()
      })
      this.broadcast({
        type: 'log',
        sessionId: realId,
        text: `Session created: ${realId}`
      })
      this.broadcast({ type: 'sessions-changed' })
      this.broadcast({ type: 'runtime', state: runner.getState() })
    })

    runner.on('runtime', (state: SessionRuntimeState) => {
      this.broadcast({ type: 'runtime', state })
    })
    runner.on('message', (message: ChatMessage) => {
      this.broadcast({ type: 'message', sessionId: runner.getState().sessionId, message })
    })
    runner.on('tool', (message: ChatMessage) => {
      this.broadcast({ type: 'tool', sessionId: runner.getState().sessionId, message })
    })
    runner.on(
      'tool-result',
      (payload: { toolUseId: string; output: string; isError: boolean }) => {
        this.broadcast({
          type: 'tool-result',
          sessionId: runner.getState().sessionId,
          ...payload
        })
      }
    )
    runner.on('log', (text: string) => {
      this.broadcast({ type: 'log', sessionId: runner.getState().sessionId, text })
    })
    runner.on('auth-failed', (message: string) => {
      this.broadcast({ type: 'auth-failed', sessionId: runner.getState().sessionId, message })
    })
    runner.on('auth-ok', () => {
      this.broadcast({ type: 'auth-ok', sessionId: runner.getState().sessionId })
    })

    return runner
  }
}
