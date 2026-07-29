import { randomUUID } from 'crypto'
import { dialog, BrowserWindow } from 'electron'
import type {
  ChatMessage,
  ClaudeSessionInfo,
  NewSessionRequest,
  SendPromptRequest,
  SessionEvent,
  SessionRuntimeState
} from '../../shared/types'
import { discoverSessions } from './sessionDiscovery'
import { readTranscriptMessages } from './transcriptReader'
import { SessionRunner, isLocalSlashCommand } from './sessionRunner'
import { findClaudeExecutable } from './finder'
import { discoverSlashCommands } from './slashDiscovery'
import { getClaudeUsage } from './usageService'

export class SessionManager {
  private runners = new Map<string, SessionRunner>()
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

  async listSessions(): Promise<ClaudeSessionInfo[]> {
    return discoverSessions()
  }

  async getTranscript(sessionId: string, transcriptPath: string): Promise<ChatMessage[]> {
    return readTranscriptMessages(transcriptPath)
  }

  async findClaude(): Promise<string | null> {
    return findClaudeExecutable()
  }

  async getUsage(force = false) {
    return getClaudeUsage(force)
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
    return this.runners.get(sessionId)?.getState() ?? null
  }

  setAutoResume(sessionId: string, enabled: boolean): SessionRuntimeState {
    this.autoResumeFlags.set(sessionId, enabled)
    const runner = this.runners.get(sessionId)
    if (runner) {
      runner.setAutoResume(enabled)
      return runner.getState()
    }
    return {
      sessionId,
      status: 'idle',
      autoResume: enabled,
      model: null,
      permissionMode: 'acceptEdits',
      tokensLabel: null,
      durationLabel: null,
      thinkingLabel: null,
      rateLimit: null,
      resumeAt: null,
      lastError: null
    }
  }

  setModel(sessionId: string, model: string | null): SessionRuntimeState {
    const runner = this.ensureRunner(sessionId)
    runner.setModel(model)
    return runner.getState()
  }

  setPermissionMode(sessionId: string, mode: string): SessionRuntimeState {
    const runner = this.ensureRunner(sessionId)
    runner.setPermissionMode(mode)
    return runner.getState()
  }

  private ensureRunner(sessionId: string, cwd = process.cwd()): SessionRunner {
    let runner = this.runners.get(sessionId)
    if (!runner) {
      runner = this.createRunner(sessionId, {
        cwd,
        autoResume: this.autoResumeFlags.get(sessionId) ?? false
      })
      this.runners.set(sessionId, runner)
    }
    return runner
  }

  async openSession(
    session: ClaudeSessionInfo,
    autoResume = false
  ): Promise<SessionRuntimeState> {
    const enabled = this.autoResumeFlags.get(session.sessionId) ?? autoResume
    this.autoResumeFlags.set(session.sessionId, enabled)

    let runner = this.runners.get(session.sessionId)
    if (!runner) {
      runner = this.createRunner(session.sessionId, {
        cwd: session.cwd,
        autoResume: enabled,
        model: session.lastModel ?? undefined,
        permissionMode: session.lastPermissionMode ?? 'acceptEdits'
      })
      this.runners.set(session.sessionId, runner)
    } else {
      runner.setAutoResume(enabled)
      if (session.lastModel) runner.setModel(session.lastModel)
      if (session.lastPermissionMode) runner.setPermissionMode(session.lastPermissionMode)
    }

    return runner.getState()
  }

  async closeSession(sessionId: string): Promise<void> {
    const runner = this.runners.get(sessionId)
    if (runner) {
      await runner.stop()
      this.runners.delete(sessionId)
    }
    // Do not persist auto-resume; drop in-memory flag when tab closed
    this.autoResumeFlags.delete(sessionId)
  }

  async sendPrompt(req: SendPromptRequest): Promise<void> {
    let runner = this.runners.get(req.sessionId)
    if (!runner) {
      runner = this.createRunner(req.sessionId, {
        cwd: req.cwd || process.cwd(),
        autoResume: this.autoResumeFlags.get(req.sessionId) ?? false
      })
      this.runners.set(req.sessionId, runner)
    }

    const state = runner.getState()
    if (state.status === 'paused_limit') {
      throw new Error('Paused until usage limit resets')
    }

    // Local slash commands must not spawn Claude print-mode (they fail there)
    if (isLocalSlashCommand(req.prompt)) {
      runner.sendPrompt(req.prompt)
      return
    }

    if (!runner.isAlive()) {
      await runner.start({
        resume: true,
        prompt: req.prompt
      })
    } else {
      runner.sendPrompt(req.prompt)
    }
  }

  async cancelTurn(sessionId: string): Promise<SessionRuntimeState | null> {
    const runner = this.runners.get(sessionId)
    if (!runner) return null
    await runner.cancelTurn()
    return runner.getState()
  }

  async newSession(req: NewSessionRequest): Promise<SessionRuntimeState> {
    const tempId = randomUUID()
    const runner = this.createRunner(tempId, {
      cwd: req.cwd,
      permissionMode: req.permissionMode ?? 'acceptEdits',
      model: req.model,
      autoResume: false
    })

    // Remap when real session_id arrives
    runner.on('session-id', (realId: string, previous: string) => {
      if (realId === previous) return
      this.runners.delete(previous)
      this.runners.set(realId, runner)
      const flag = this.autoResumeFlags.get(previous)
      if (flag !== undefined) {
        this.autoResumeFlags.delete(previous)
        this.autoResumeFlags.set(realId, flag)
      }
      this.broadcast({
        type: 'log',
        sessionId: realId,
        text: `Session created: ${realId}`
      })
      this.broadcast({ type: 'sessions-changed' })
      this.broadcast({ type: 'runtime', state: runner.getState() })
    })

    this.runners.set(tempId, runner)
    await runner.start({
      resume: false,
      prompt: req.prompt
    })

    return runner.getState()
  }

  async dispose(): Promise<void> {
    for (const runner of this.runners.values()) {
      await runner.stop()
    }
    this.runners.clear()
    this.autoResumeFlags.clear()
  }

  private createRunner(
    sessionId: string,
    opts: { cwd: string; autoResume?: boolean; permissionMode?: string; model?: string }
  ): SessionRunner {
    const runner = new SessionRunner(sessionId, {
      cwd: opts.cwd,
      autoResume: opts.autoResume,
      permissionMode: opts.permissionMode,
      model: opts.model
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
