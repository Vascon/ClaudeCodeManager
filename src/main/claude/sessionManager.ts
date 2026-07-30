import { randomUUID } from 'crypto'
import { dialog, BrowserWindow } from 'electron'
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
import { transcriptHasSessionLimit, lastAssistantMessage, parseResetFromLimitText } from '../../shared/sessionLimit'
import { pickFutureResetMs } from '../../shared/limitResume'

export class SessionManager {
  private runners = new Map<string, SessionRunner>()
  /** temp UUID → real Claude session id after system/init */
  private sessionAliases = new Map<string, string>()
  /** In-memory only — never persisted to disk */
  private autoResumeFlags = new Map<string, boolean>()
  private windows: BrowserWindow[] = []

  attachWindow(win: BrowserWindow): void {
    this.windows.push(win)
    win.on('closed', () => {
      this.windows = this.windows.filter((w) => w !== win)
    })
  }

  private broadcast(event: SessionEvent): void {
    for (const win of this.windows) {
      if (!win.isDestroyed()) {
        win.webContents.send('session-event', event)
      }
    }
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
    // Keep pause countdowns aligned with the sidebar usage bars.
    for (const runner of new Set(this.runners.values())) {
      if (runner.getState().status === 'paused_limit') {
        runner.syncResumeFromUsage(snap)
      }
    }
    return snap
  }

  async pickFolder(): Promise<string | null> {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory']
    })
    return result.canceled ? null : result.filePaths[0] ?? null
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
      runner.setAutoResume(enabled)
      if (session.lastModel) await runner.setModel(session.lastModel)
      if (session.lastPermissionMode) runner.setPermissionMode(session.lastPermissionMode)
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

    this.runners.set(tempId, runner)
    // Do not spawn Claude yet — the user sends the first prompt from the composer.
    this.broadcast({ type: 'runtime', state: runner.getState() })
    return runner.getState()
  }

  async dispose(): Promise<void> {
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
    const runner = new SessionRunner(sessionId, {
      cwd: opts.cwd,
      autoResume: opts.autoResume,
      permissionMode: opts.permissionMode,
      model: opts.model,
      existingSession: opts.existingSession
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
    runner.on('log', (text: string) => {
      this.broadcast({ type: 'log', sessionId: runner.getState().sessionId, text })
    })

    return runner
  }
}
