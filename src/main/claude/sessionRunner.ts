import { ChildProcessWithoutNullStreams, spawn } from 'child_process'
import { EventEmitter } from 'events'
import type {
  AskQuestion,
  ChatMessage,
  ClaudeUsageSnapshot,
  PendingUserPrompt,
  PromptDecision,
  RateLimitInfo,
  SessionRuntimeState,
  SessionStatus
} from '../../shared/types'
import { isSessionLimitMessage, parseResetFromLimitText } from '../../shared/sessionLimit'
import {
  ALREADY_RESET_RESUME_DELAY_MS,
  RESUME_RETRY_DELAY_MS,
  computeResumeAtMs,
  isResetInPast,
  makeResumeBufferMs,
  parseUsageResetsAtMs,
  pickFutureResetMs,
  resolveLimitResetMs,
  shouldReplaceResumeAt,
  type ResumeSource
} from '../../shared/limitResume'
import { findClaudeExecutable } from './finder'
import { getCachedClaudeUsage, getClaudeUsage } from './usageService'
import { formatAuthFailureMessage, isAuthFailureMessage } from './authMessages'

const RESUME_PROMPT =
  'Continue exactly where you left off. The previous turn was interrupted because a usage limit was reached and has now reset. Do not restart the task from scratch — pick up mid-work using the existing conversation context and finish what was in progress.'

const LIMIT_PATTERNS = [
  /you'?ve hit your? (?:usage )?limit/i,
  /5[\s-]?hour(?:ly)? (?:usage )?limit/i,
  /usage limit(?:s)? (?:reached|reset)/i,
  /rate limit/i,
  /resets?\s+(?:at\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i,
  /limit.*?resets?\s+(?:in\s+)?([^.\n]+)/i
]

export interface RunnerOptions {
  sessionId?: string
  cwd: string
  permissionMode?: string
  model?: string
  name?: string
  autoResume?: boolean
  resumeOnStart?: boolean
  initialPrompt?: string
  /** True when sessionId is an existing Claude Code session (safe to --resume). */
  existingSession?: boolean
}

export class SessionRunner extends EventEmitter {
  sessionId: string
  private process: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private status: SessionStatus = 'idle'
  private autoResume: boolean
  private model: string | null = null
  private permissionMode: string
  private fastMode = false
  private cwd: string
  private tokensLabel: string | null = null
  private durationLabel: string | null = null
  private thinkingLabel: string | null = null
  private rateLimit: RateLimitInfo | null = null
  private resumeAt: Date | null = null
  private resumeTimer: NodeJS.Timeout | null = null
  private lastError: string | null = null
  private startedAt: number | null = null
  private pendingResumePrompt = false
  private closed = false
  private lineCarry = ''
  private lastEmittedText: string | null = null
  private cancelling = false
  private pendingPrompts = new Map<string, PendingUserPrompt & { rawInput: Record<string, unknown> }>()
  /** Set after Claude emits system/init — required before --resume is safe. */
  private sessionBound = false

  constructor(sessionId: string, opts: RunnerOptions) {
    super()
    this.sessionId = sessionId
    this.cwd = opts.cwd
    this.permissionMode = opts.permissionMode ?? 'acceptEdits'
    this.autoResume = opts.autoResume ?? false
    this.model = sanitizePreferredModel(opts.model ?? null)
    this.sessionBound = Boolean(opts.existingSession)
  }

  getState(): SessionRuntimeState {
    return {
      sessionId: this.sessionId,
      status: this.status,
      autoResume: this.autoResume,
      model: this.model,
      permissionMode: this.permissionMode,
      fastMode: this.fastMode,
      tokensLabel: this.tokensLabel,
      durationLabel: this.durationLabel,
      thinkingLabel: this.thinkingLabel,
      rateLimit: this.rateLimit,
      resumeAt: this.resumeAt?.toISOString() ?? null,
      lastError: this.lastError,
      pendingPrompt: this.getPrimaryPendingPrompt()
    }
  }

  private getPrimaryPendingPrompt(): PendingUserPrompt | null {
    const first = this.pendingPrompts.values().next().value
    if (!first) return null
    const { rawInput: _raw, ...prompt } = first
    return prompt
  }

  setAutoResume(enabled: boolean): void {
    this.autoResume = enabled
    if (!enabled) {
      this.clearResumeTimer()
      // Keep paused_limit so the UI still shows the session is blocked until reset;
      // only the auto-resume timer is cancelled.
    } else if (this.status === 'paused_limit') {
      const now = Date.now()
      if (!this.resumeAt || this.resumeAt.getTime() <= now) {
        const base =
          this.rateLimit?.resetsAt && this.rateLimit.resetsAt > now
            ? this.rateLimit.resetsAt
            : now + RESUME_RETRY_DELAY_MS
        this.resumeAt = new Date(computeResumeAtMs(base, now, makeResumeBufferMs()))
      }
      this.scheduleResume()
      this.thinkingLabel = 'paused — usage limit'
    }
    this.emitRuntime()
  }

  /**
   * Arm pause + optional auto-resume from a transcript that already ended on a
   * session-limit message (app reopen / toggle auto-resume after the fact).
   */
  armSessionLimitPause(resetsAtMs: number | null): void {
    const now = Date.now()
    // Prefer OAuth usage reset (same source as the sidebar) over a bare fallback.
    const oauthMs = parseUsageResetsAtMs(getCachedClaudeUsage(), now)
    const effective =
      pickFutureResetMs(oauthMs, resetsAtMs, now) ?? resetsAtMs

    // Already paused — still allow a better reset time to replace a 5h fallback.
    if (this.status === 'paused_limit' && this.resumeAt) {
      if (effective != null && effective > now) {
        this.applyResumeAt(effective, {
          source: 'transcript_refine',
          resumeSource: oauthMs === effective ? 'oauth' : 'transcript'
        })
      }
      if (this.autoResume) this.scheduleResume()
      this.emitRuntime()
      void this.refineResumeFromUsage()
      return
    }

    // Limit already elapsed.
    if (isResetInPast(effective, now)) {
      if (this.autoResume) {
        this.status = 'paused_limit'
        this.thinkingLabel = 'paused — usage limit'
        this.resumeAt = new Date(now + ALREADY_RESET_RESUME_DELAY_MS)
        this.rateLimit = {
          status: 'rejected',
          resetsAt: effective,
          rateLimitType: 'five_hour',
          raw: { source: 'transcript', alreadyReset: true, resumeSource: 'transcript' }
        }
        this.emit('message', {
          id: `limit-arm-${Date.now()}`,
          role: 'system',
          text: 'Session was stopped by a usage limit that has now reset. Auto-resume will continue shortly…',
          timestamp: new Date().toISOString(),
          meta: 'limit'
        } satisfies ChatMessage)
        this.scheduleResume()
        this.emitRuntime()
        return
      }

      // Auto-resume off — surface "ready now", never invent a fresh 5h wait.
      this.status = 'paused_limit'
      this.thinkingLabel = 'paused — usage limit'
      this.resumeAt = new Date(now)
      this.rateLimit = {
        status: 'rejected',
        resetsAt: effective,
        rateLimitType: 'five_hour',
        raw: { source: 'transcript', alreadyReset: true, resumeSource: 'transcript' }
      }
      this.emitRuntime()
      return
    }

    this.enterLimitPause(
      {
        status: 'rejected',
        resetsAt: effective && effective > now ? effective : null,
        rateLimitType: 'five_hour',
        raw: { source: 'transcript' }
      },
      { silent: false }
    )
  }

  async setModel(model: string | null): Promise<void> {
    const next = sanitizePreferredModel(model)
    if (next === this.model) {
      this.emitRuntime()
      return
    }
    this.model = next
    // Model is only applied at spawn — drop the live process so the next turn uses it
    if (this.isAlive()) {
      await this.stopProcess()
      if (this.status === 'running' || this.status === 'waiting' || this.status === 'resuming') {
        this.status = 'idle'
        this.thinkingLabel = null
        this.pendingPrompts.clear()
      }
    }
    this.emitRuntime()
  }

  setPermissionMode(mode: string): void {
    this.permissionMode = mode || 'acceptEdits'
    this.emitRuntime()
  }

  async setFastMode(enabled: boolean): Promise<void> {
    this.fastMode = enabled
    if (this.isAlive()) {
      await this.stopProcess()
      if (this.status === 'running' || this.status === 'waiting' || this.status === 'resuming') {
        this.status = 'idle'
        this.thinkingLabel = null
        this.pendingPrompts.clear()
      }
    }
    this.emitRuntime()
  }

  async start(opts: {
    resume?: boolean
    prompt?: string
    isLimitResume?: boolean
  }): Promise<void> {
    if (this.process) {
      await this.stopProcess()
    }

    const claude = await findClaudeExecutable()
    if (!claude) throw new Error('Claude Code CLI not found')

    const args = [
      '-p',
      '--output-format',
      'stream-json',
      '--input-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      this.permissionMode,
      // Route AskUserQuestion + tool approvals through control_request on stdout
      '--permission-prompt-tool',
      'stdio'
    ]

    if (opts.resume) {
      args.push('--resume', this.sessionId)
    }

    if (this.model) {
      // Always pin the user-selected model on every spawn/resume turn
      args.push('--model', this.model)
    } else {
      // Explicit default: clear overrides so the account default is used
      args.push('--model', 'default')
    }

    if (this.fastMode) {
      args.push('--settings', JSON.stringify({ fastMode: true }))
    }

    this.status = opts.isLimitResume ? 'resuming' : 'running'
    this.startedAt = Date.now()
    this.lastError = null
    this.pendingResumePrompt = Boolean(opts.isLimitResume)
    this.pendingPrompts.clear()
    this.emitRuntime()

    this.process = spawn(claude, args, {
      cwd: this.cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        // Ensure UTF-8 on Windows consoles
        PYTHONIOENCODING: 'utf-8'
      }
    })

    this.process.stdout.setEncoding('utf8')
    this.process.stderr.setEncoding('utf8')

    this.process.stdout.on('data', (chunk: string) => this.onStdout(chunk))
    this.process.stderr.on('data', (chunk: string) => {
      const text = String(chunk)
      this.emit('log', text)
      this.detectLimitFromText(text)
    })

    this.process.on('error', (err) => {
      this.lastError = err.message
      this.status = 'error'
      this.emitRuntime()
    })

    this.process.on('close', (code) => {
      this.process = null
      this.pendingPrompts.clear()
      if (this.closed) return
      if (this.cancelling) return

      if (this.status === 'paused_limit' && this.autoResume) {
        // waiting for timer
        this.emitRuntime()
        return
      }

      if (this.status === 'running' || this.status === 'resuming' || this.status === 'waiting') {
        this.status = code === 0 ? 'idle' : 'error'
        if (code && code !== 0 && !this.lastError) {
          this.lastError = `Claude exited with code ${code}`
        }
        this.thinkingLabel = null
        if (this.status === 'error' && this.lastError) {
          this.emit('message', {
            id: `exit-${Date.now()}`,
            role: 'system',
            text: this.lastError,
            timestamp: new Date().toISOString(),
            meta: 'error'
          } satisfies ChatMessage)
        }
        this.emitRuntime()
      }
    })

    // Give the process a moment, then send prompt if any
    const prompt = opts.isLimitResume ? RESUME_PROMPT : opts.prompt
    if (prompt) {
      setTimeout(() => {
        try {
          this.sendPrompt(prompt)
        } catch (e) {
          this.lastError = e instanceof Error ? e.message : String(e)
          this.emitRuntime()
        }
      }, 400)
    }
  }

  sendPrompt(prompt: string): void {
    if (this.status === 'paused_limit') {
      throw new Error('Session is paused until the usage limit resets')
    }
    if (this.pendingPrompts.size > 0) {
      throw new Error('Claude is waiting for your choice — use the options above the composer')
    }

    const trimmed = prompt.trim()
    const local = handleLocalSlashCommand(trimmed, this)
    if (local) {
      this.emit('message', {
        id: `local-user-${Date.now()}`,
        role: 'user',
        text: trimmed,
        timestamp: new Date().toISOString()
      } satisfies ChatMessage)
      this.emit('message', {
        id: `local-sys-${Date.now()}`,
        role: 'system',
        text: local,
        timestamp: new Date().toISOString(),
        meta: 'local'
      } satisfies ChatMessage)
      this.lastEmittedText = local
      this.status = 'idle'
      this.thinkingLabel = null
      this.emitRuntime()
      return
    }

    if (!this.process?.stdin.writable) {
      throw new Error('Session process is not running. Open/resume the session first.')
    }

    const payload = JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: prompt
      }
    })

    this.process.stdin.write(payload + '\n')
    this.status = 'running'
    this.thinkingLabel = 'working…'
    this.cancelling = false
    this.emit('message', {
      id: `local-${Date.now()}`,
      role: 'user',
      text: prompt,
      timestamp: new Date().toISOString()
    } satisfies ChatMessage)
    this.emitRuntime()
  }

  respondToPrompt(decision: PromptDecision): void {
    const pending = this.pendingPrompts.get(decision.requestId)
    if (!pending) {
      throw new Error('No pending prompt with that request id')
    }
    if (!this.process?.stdin.writable) {
      throw new Error('Session process is not running')
    }

    let responseBody: Record<string, unknown>
    if (decision.behavior === 'deny') {
      responseBody = {
        behavior: 'deny',
        message: decision.message?.trim() || 'User denied this action'
      }
    } else if (pending.kind === 'ask_user_question') {
      const answers: Record<string, string | string[]> = { ...(decision.answers ?? {}) }
      responseBody = {
        behavior: 'allow',
        updatedInput: {
          questions: pending.rawInput.questions ?? pending.questions,
          answers
        }
      }
    } else {
      responseBody = {
        behavior: 'allow',
        updatedInput: decision.updatedInput ?? pending.rawInput
      }
    }

    const payload = JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: decision.requestId,
        response: responseBody
      }
    })
    this.process.stdin.write(payload + '\n')

    this.pendingPrompts.delete(decision.requestId)
    this.status = this.pendingPrompts.size > 0 ? 'waiting' : 'running'
    this.thinkingLabel = this.pendingPrompts.size > 0 ? 'waiting for your choice…' : 'working…'

    const summary =
      decision.behavior === 'deny'
        ? `Denied ${pending.toolName}`
        : pending.kind === 'ask_user_question'
          ? formatAskAnswers(decision.answers)
          : `Allowed ${pending.toolName}`

    this.emit('message', {
      id: `prompt-${Date.now()}`,
      role: 'user',
      text: summary,
      timestamp: new Date().toISOString(),
      meta: 'prompt-response'
    } satisfies ChatMessage)
    this.emitRuntime()
  }

  isAlive(): boolean {
    return Boolean(this.process && !this.process.killed && this.process.exitCode === null)
  }

  /** Whether --resume is safe (Claude has bound a real session id). */
  canResumeSession(): boolean {
    return this.sessionBound
  }

  /** Stop the current turn without closing the session tab. */
  async cancelTurn(): Promise<void> {
    if (this.status === 'paused_limit') {
      return
    }
    if (!this.isAlive() && this.status !== 'running' && this.status !== 'resuming' && this.status !== 'waiting') {
      return
    }

    this.cancelling = true
    this.clearResumeTimer()
    // Prefer a clean interrupt so Anthropic can stop sooner; then kill the process.
    try {
      this.writeControlInterrupt()
    } catch {
      // ignore
    }
    // Best-effort deny so Claude doesn't hang if stop is slow
    for (const [requestId] of this.pendingPrompts) {
      try {
        this.writeControlDeny(requestId, 'Cancelled by user')
      } catch {
        // ignore
      }
    }
    this.pendingPrompts.clear()
    // Brief pause so interrupt can flush before hard kill
    await new Promise((r) => setTimeout(r, 150))
    await this.stopProcess()
    this.cancelling = false
    this.status = 'idle'
    this.thinkingLabel = null
    this.lastError = null
    this.emit('message', {
      id: `cancel-${Date.now()}`,
      role: 'system',
      text: 'Stopped. Note: usage already sent to the API is still counted toward your limit.',
      timestamp: new Date().toISOString(),
      meta: 'cancelled'
    } satisfies ChatMessage)
    this.emitRuntime()
  }

  private writeControlInterrupt(): void {
    if (!this.process?.stdin.writable) return
    const requestId = `interrupt-${Date.now()}`
    const payload = JSON.stringify({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'interrupt' }
    })
    this.process.stdin.write(payload + '\n')
  }

  private writeControlDeny(requestId: string, message: string): void {
    if (!this.process?.stdin.writable) return
    const payload = JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response: { behavior: 'deny', message, interrupt: true }
      }
    })
    this.process.stdin.write(payload + '\n')
  }

  async stop(): Promise<void> {
    this.closed = true
    this.clearResumeTimer()
    await this.stopProcess()
    this.status = 'idle'
    this.emitRuntime()
  }

  private async stopProcess(): Promise<void> {
    const proc = this.process
    if (!proc) return
    this.process = null
    const pid = proc.pid

    try {
      proc.stdin.end()
    } catch {
      // ignore
    }

    if (process.platform === 'win32' && pid) {
      await new Promise<void>((resolve) => {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        })
        killer.on('close', () => resolve())
        killer.on('error', () => {
          try {
            proc.kill()
          } catch {
            // ignore
          }
          resolve()
        })
        setTimeout(resolve, 2000)
      })
      return
    }

    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        try {
          proc.kill('SIGKILL')
        } catch {
          // ignore
        }
        resolve()
      }, 1500)
      proc.once('close', () => {
        clearTimeout(t)
        resolve()
      })
      try {
        proc.kill('SIGTERM')
      } catch {
        clearTimeout(t)
        resolve()
      }
    })
  }

  private onStdout(chunk: string): void {
    // Defensive: rate_limit_event can be injected mid-line in some CLI versions
    const data = this.lineCarry + chunk
    const parts = data.split(/\r?\n/)
    this.lineCarry = parts.pop() ?? ''

    for (const rawLine of parts) {
      const line = rawLine.trim()
      if (!line) continue
      this.handleLine(line)
    }
  }

  private handleLine(line: string): void {
    // Try direct parse; if fails, try to extract embedded rate_limit_event
    let obj: Record<string, unknown> | null = null
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      const extracted = extractEmbeddedJson(line)
      if (extracted) {
        this.handleRateLimit(extracted.parsed)
        const cleaned = line.replace(extracted.raw, '')
        try {
          obj = JSON.parse(cleaned) as Record<string, unknown>
        } catch {
          return
        }
      } else {
        this.detectLimitFromText(line)
        return
      }
    }

    if (!obj) return
    const type = obj.type as string | undefined

    if (type === 'control_request') {
      this.handleControlRequest(obj)
      return
    }

    if (type === 'control_cancel_request') {
      const requestId =
        (typeof obj.request_id === 'string' && obj.request_id) ||
        (typeof (obj.request as { request_id?: string } | undefined)?.request_id === 'string'
          ? (obj.request as { request_id: string }).request_id
          : null)
      if (requestId) {
        this.pendingPrompts.delete(requestId)
        this.status = this.pendingPrompts.size > 0 ? 'waiting' : 'running'
        this.thinkingLabel = this.pendingPrompts.size > 0 ? 'waiting for your choice…' : 'working…'
        this.emitRuntime()
      }
      return
    }

    if (type === 'rate_limit_event') {
      this.handleRateLimit(obj)
      return
    }

    if (type === 'system' && obj.subtype === 'init') {
      this.sessionBound = true
      if (typeof obj.session_id === 'string' && obj.session_id !== this.sessionId) {
        const previous = this.sessionId
        this.sessionId = obj.session_id
        this.emit('session-id', obj.session_id, previous)
      }
      // Never overwrite the user-selected model with CLI placeholders like "<synthetic>"
      // The preferred model is only set via setModel / constructor and is what we pass to --model.
      this.emitRuntime()
      return
    }

    if (type === 'assistant' || type === 'user') {
      const message = obj.message as { content?: unknown; role?: string } | undefined
      const text = flattenContent(message?.content)
      if (!text && type === 'user') return

      const toolUse = Array.isArray(message?.content)
        ? (message!.content as { type?: string; name?: string }[]).find((b) => b.type === 'tool_use')
        : undefined

      if (toolUse?.name) {
        // AskUserQuestion is surfaced as an interactive card via control_request
        if (toolUse.name !== 'AskUserQuestion') {
          this.emit('tool', {
            id: String(obj.uuid ?? `tool-${Date.now()}`),
            role: 'tool',
            text: text || `Used ${toolUse.name}`,
            timestamp: new Date().toISOString(),
            toolName: toolUse.name,
            meta: `Used ${toolUse.name}`
          } satisfies ChatMessage)
        }
      } else if (type === 'assistant' && text) {
        this.lastEmittedText = text
        this.emit('message', {
          id: String(obj.uuid ?? `asst-${Date.now()}`),
          role: 'assistant',
          text,
          timestamp: new Date().toISOString()
        } satisfies ChatMessage)
      }

      this.detectLimitFromText(text)
      this.emitRuntime()
      return
    }

    if (type === 'result') {
      const isError = Boolean(obj.is_error)
      const resultText = typeof obj.result === 'string' ? obj.result : ''
      // stream-json already emits assistant text; result often duplicates it
      if (resultText && resultText.trim() !== (this.lastEmittedText ?? '').trim()) {
        this.lastEmittedText = resultText
        this.emit('message', {
          id: `result-${Date.now()}`,
          role: isError ? 'system' : 'assistant',
          text: resultText,
          timestamp: new Date().toISOString(),
          meta: isError ? 'error' : undefined
        } satisfies ChatMessage)
      }

      const usage = obj.usage as Record<string, number> | undefined
      if (usage) {
        const inTok = usage.input_tokens ?? 0
        const outTok = usage.output_tokens ?? 0
        const total = inTok + outTok
        this.tokensLabel = total >= 1000 ? `${(total / 1000).toFixed(1)}k tokens` : `${total} tokens`
      }

      if (typeof obj.duration_ms === 'number') {
        this.durationLabel = formatDuration(obj.duration_ms)
      }

      this.thinkingLabel = null
      this.detectLimitFromText(resultText)
      this.detectLimitFromText(typeof obj.error === 'string' ? obj.error : '')

      if (this.status !== 'paused_limit') {
        this.status = isError ? 'error' : 'idle'
        if (isError) {
          const errText = resultText || 'Claude returned an error'
          this.lastError = isAuthFailureMessage(errText)
            ? formatAuthFailureMessage(errText)
            : errText
          if (isAuthFailureMessage(errText)) {
            this.emit('message', {
              id: `auth-${Date.now()}`,
              role: 'system',
              text: this.lastError,
              timestamp: new Date().toISOString(),
              meta: 'error'
            } satisfies ChatMessage)
          }
        }
      }
      this.emitRuntime()
    }
  }

  private handleControlRequest(obj: Record<string, unknown>): void {
    const requestId =
      (typeof obj.request_id === 'string' && obj.request_id) ||
      (typeof obj.requestId === 'string' && obj.requestId) ||
      null
    const request = (obj.request ?? {}) as Record<string, unknown>
    const subtype = typeof request.subtype === 'string' ? request.subtype : ''

    if (!requestId) {
      this.emit('log', `control_request missing request_id: ${JSON.stringify(obj).slice(0, 300)}`)
      return
    }

    // Keep stream alive for hooks if CLI registers any via initialize — no-op continue
    if (subtype === 'hook_callback') {
      this.writeControlSuccess(requestId, { continue_: true, continue: true })
      return
    }

    if (subtype !== 'can_use_tool' && subtype !== 'permission') {
      this.emit('log', `Ignoring control_request subtype=${subtype}`)
      // Don't leave CLI hanging on unknown interactive subtypes
      if (subtype) {
        this.writeControlSuccess(requestId, {
          behavior: 'deny',
          message: `Unsupported control request: ${subtype}`
        })
      }
      return
    }

    const toolName =
      (typeof request.tool_name === 'string' && request.tool_name) ||
      (typeof request.toolName === 'string' && request.toolName) ||
      'Tool'
    const rawInput = (
      (request.input as Record<string, unknown> | undefined) ??
      (request.tool_input as Record<string, unknown> | undefined) ??
      {}
    ) as Record<string, unknown>
    const toolUseId =
      (typeof request.tool_use_id === 'string' && request.tool_use_id) ||
      (typeof request.toolUseId === 'string' && request.toolUseId) ||
      undefined
    const title = typeof request.title === 'string' ? request.title : undefined
    const description = typeof request.description === 'string' ? request.description : undefined
    const displayName = typeof request.display_name === 'string' ? request.display_name : undefined

    let pending: PendingUserPrompt & { rawInput: Record<string, unknown> }

    if (toolName === 'AskUserQuestion') {
      pending = {
        kind: 'ask_user_question',
        requestId,
        toolUseId,
        toolName,
        questions: normalizeAskQuestions(rawInput.questions),
        title,
        description,
        rawInput
      }
    } else {
      pending = {
        kind: 'permission',
        requestId,
        toolUseId,
        toolName,
        input: rawInput,
        title,
        description,
        displayName,
        rawInput
      }
    }

    this.pendingPrompts.set(requestId, pending)
    this.status = 'waiting'
    this.thinkingLabel =
      pending.kind === 'ask_user_question' ? 'waiting for your answer…' : 'waiting for permission…'
    this.emit('log', `prompt: ${pending.kind} ${toolName} (${requestId})`)
    this.emitRuntime()
  }

  private writeControlSuccess(requestId: string, response: Record<string, unknown>): void {
    if (!this.process?.stdin.writable) return
    const payload = JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response
      }
    })
    this.process.stdin.write(payload + '\n')
  }

  private handleRateLimit(obj: Record<string, unknown>): void {
    const info = (obj.rate_limit_info ?? obj.rateLimitInfo ?? {}) as Record<string, unknown>
    const normalized = normalizeRateLimit(info)
    this.rateLimit = normalized

    const rejected =
      normalized.status === 'rejected' ||
      (normalized.rateLimitType === 'five_hour' && (normalized.utilization ?? 0) >= 0.99) ||
      (normalized.status === 'allowed_warning' && (normalized.utilization ?? 0) >= 1)

    // Always surface info
    this.emit('log', `rate_limit: ${JSON.stringify(normalized)}`)

    if (normalized.status === 'rejected' || looksLikeHardLimit(normalized)) {
      this.enterLimitPause(normalized)
    } else if (rejected && this.autoResume) {
      this.enterLimitPause(normalized)
    }

    this.emitRuntime()
  }

  private detectLimitFromText(text: string): void {
    if (!text) return
    // Explicit session-limit copy from Claude — always pause (parse "resets 8:10pm")
    if (isSessionLimitMessage(text)) {
      const fromText = parseResetFromLimitText(text)
      this.enterLimitPause({
        status: 'rejected',
        resetsAt: fromText,
        rateLimitType: 'five_hour',
        raw: { source: 'session_limit_text', text: text.slice(0, 500) }
      })
      // Prefer OAuth five_hour.resets_at when available (more precise than clock text)
      void this.refineResumeFromUsage()
      return
    }
    for (const re of LIMIT_PATTERNS) {
      if (re.test(text)) {
        const resetsAt = parseResetFromLimitText(text)

        // use 5 hours from now as last resort only when hard limit language is present
        const hard =
          /hit your|limit reached|5[\s-]?hour|weekly limit|usage limit/i.test(text) &&
          !/approaching/i.test(text)

        if (hard) {
          this.enterLimitPause({
            status: 'rejected',
            resetsAt,
            rateLimitType: 'five_hour',
            raw: { source: 'text', text: text.slice(0, 500) }
          })
          void this.refineResumeFromUsage()
        }
        break
      }
    }
  }

  /**
   * Sync pause countdown from a usage snapshot (sidebar / OAuth).
   * Always preferred over the coarse 5h fallback.
   */
  syncResumeFromUsage(usage: ClaudeUsageSnapshot | null | undefined): void {
    if (this.status !== 'paused_limit') return
    const resetsAtMs = parseUsageResetsAtMs(usage, Date.now())
    if (resetsAtMs == null) return
    this.applyResumeAt(resetsAtMs, { source: 'oauth', resumeSource: 'oauth' })
  }

  /** Replace a coarse fallback timer with OAuth usage reset when possible. */
  private async refineResumeFromUsage(): Promise<void> {
    if (this.status !== 'paused_limit') return
    try {
      // Instant path: whatever the sidebar already knows.
      const cached = getCachedClaudeUsage()
      this.syncResumeFromUsage(cached)

      // Then refresh (may 429 — usageService keeps last good / stale).
      const usage = await getClaudeUsage(true)
      this.syncResumeFromUsage(usage)
    } catch {
      // keep text-parsed / fallback timer
    }
  }

  private currentResumeSource(): ResumeSource | null {
    const raw = this.rateLimit?.raw
    const src = raw && typeof raw.resumeSource === 'string' ? raw.resumeSource : null
    if (src === 'oauth' || src === 'text' || src === 'transcript' || src === 'fallback' || src === 'manual') {
      return src
    }
    // Legacy: missing resetsAt means we invented the timer.
    if (this.rateLimit && (this.rateLimit.resetsAt == null || !this.rateLimit.resetsAt)) {
      return 'fallback'
    }
    return null
  }

  private applyResumeAt(resetsAtMs: number, meta?: Record<string, unknown>): void {
    const now = Date.now()
    if (resetsAtMs <= now) return
    const bufferMs = makeResumeBufferMs()
    const nextMs = computeResumeAtMs(resetsAtMs, now, bufferMs)
    const prev = this.resumeAt?.getTime() ?? null
    const prevSource = this.currentResumeSource()
    if (!shouldReplaceResumeAt(prev, nextMs, now, prevSource)) return

    const resumeSource = (meta?.resumeSource as ResumeSource | undefined) ?? 'oauth'
    this.resumeAt = new Date(nextMs)
    this.rateLimit = {
      status: 'rejected',
      resetsAt: resetsAtMs,
      rateLimitType: 'five_hour',
      raw: { ...(this.rateLimit?.raw ?? {}), ...meta, resumeSource }
    }
    if (this.autoResume) this.scheduleResume()
    this.emitRuntime()
  }

  private enterLimitPause(info: RateLimitInfo, opts?: { silent?: boolean }): void {
    const now = Date.now()
    const cachedOauth = parseUsageResetsAtMs(getCachedClaudeUsage(), now)
    const resolved = resolveLimitResetMs({
      explicitResetsAtMs: info.resetsAt,
      oauthResetsAtMs: cachedOauth,
      nowMs: now
    })
    const knownReset = resolved.resetsAtMs

    // Already paused: refine timer if we learned a real reset time; don't spam messages.
    if (this.status === 'paused_limit' && this.resumeAt) {
      if (knownReset) {
        this.applyResumeAt(knownReset, {
          source: 'enter_refine',
          resumeSource: resolved.source
        })
      }
      void this.stopProcess()
      if (this.autoResume) this.scheduleResume()
      this.emitRuntime()
      void this.refineResumeFromUsage()
      return
    }

    this.rateLimit = {
      ...info,
      resetsAt: knownReset,
      raw: {
        ...(info.raw ?? {}),
        resumeSource: resolved.source
      }
    }
    this.status = 'paused_limit'
    this.thinkingLabel = 'paused — usage limit'
    this.resumeAt = new Date(computeResumeAtMs(knownReset, now, makeResumeBufferMs()))

    if (!opts?.silent) {
      this.emit('message', {
        id: `limit-${Date.now()}`,
        role: 'system',
        text: this.autoResume
          ? `5-hour usage limit reached. Auto-resume is ON — will continue at ${this.resumeAt.toLocaleString()} (includes ~1–2 min buffer).`
          : `5-hour usage limit reached. Auto-resume is OFF. Enable the hourglass icon to continue automatically after reset.`,
        timestamp: new Date().toISOString(),
        meta: 'limit'
      } satisfies ChatMessage)
    }

    // Stop current process — nothing useful until reset
    void this.stopProcess()

    if (this.autoResume) {
      this.scheduleResume()
    }
    this.emitRuntime()
    // Even if cache was empty, pull OAuth (sidebar source of truth) ASAP.
    void this.refineResumeFromUsage()
  }

  private scheduleResume(): void {
    this.clearResumeTimer()
    if (!this.resumeAt) return

    const delay = Math.max(1000, this.resumeAt.getTime() - Date.now())
    this.resumeTimer = setTimeout(() => {
      void this.performAutoResume()
    }, delay)

    this.emit('log', `Auto-resume scheduled in ${Math.round(delay / 1000)}s`)
  }

  private async performAutoResume(): Promise<void> {
    if (!this.autoResume) return
    this.clearResumeTimer()
    this.resumeAt = null
    this.status = 'resuming'
    this.thinkingLabel = 'resuming after limit reset…'
    this.emitRuntime()

    this.emit('message', {
      id: `resume-${Date.now()}`,
      role: 'system',
      text: 'Usage limit reset. Resuming session from the exact point it stopped…',
      timestamp: new Date().toISOString(),
      meta: 'resume'
    } satisfies ChatMessage)

    try {
      await this.start({ resume: true, isLimitResume: true })
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e)
      if (this.autoResume) {
        // Keep trying — transient CLI/network failures should not kill auto-resume.
        this.status = 'paused_limit'
        this.thinkingLabel = 'paused — resume failed, retrying…'
        this.resumeAt = new Date(Date.now() + RESUME_RETRY_DELAY_MS)
        this.scheduleResume()
      } else {
        this.status = 'error'
      }
      this.emitRuntime()
    }
  }

  private clearResumeTimer(): void {
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer)
      this.resumeTimer = null
    }
  }

  private emitRuntime(): void {
    if (this.startedAt && (this.status === 'running' || this.status === 'resuming')) {
      this.durationLabel = formatDuration(Date.now() - this.startedAt)
    }
    this.emit('runtime', this.getState())
  }
}

function flattenContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const b = block as Record<string, unknown>
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
  }
  return parts.join('\n').trim()
}

function normalizeRateLimit(info: Record<string, unknown>): RateLimitInfo {
  const resetsAtRaw =
    info.resetsAt ?? info.resets_at ?? info.tokens_reset ?? info.requests_reset ?? null
  let resetsAt: number | null = null
  if (typeof resetsAtRaw === 'number') {
    // ms or seconds
    resetsAt = resetsAtRaw > 1e12 ? resetsAtRaw : resetsAtRaw > 1e9 ? resetsAtRaw : resetsAtRaw * 1000
  } else if (typeof resetsAtRaw === 'string') {
    const parsed = Date.parse(resetsAtRaw)
    resetsAt = Number.isNaN(parsed) ? null : parsed
  }

  return {
    status: typeof info.status === 'string' ? info.status : undefined,
    resetsAt,
    utilization:
      typeof info.utilization === 'number'
        ? info.utilization
        : typeof info.utilization === 'string'
          ? Number(info.utilization)
          : null,
    rateLimitType:
      (typeof info.rateLimitType === 'string' && info.rateLimitType) ||
      (typeof info.rate_limit_type === 'string' && info.rate_limit_type) ||
      null,
    raw: info
  }
}

function looksLikeHardLimit(info: RateLimitInfo): boolean {
  if (info.status === 'rejected') return true
  if (info.rateLimitType === 'five_hour' && (info.utilization ?? 0) >= 1) return true
  return false
}

function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000)
  const m = Math.floor(s / 60)
  const rem = s % 60
  if (m >= 60) {
    const h = Math.floor(m / 60)
    return `${h}h ${m % 60}m`
  }
  return m > 0 ? `${m}m ${rem}s` : `${rem}s`
}

function extractEmbeddedJson(
  line: string
): { raw: string; parsed: Record<string, unknown> } | null {
  const start = line.indexOf('{"type":"rate_limit_event"')
  const start2 = line.indexOf('{"type": "rate_limit_event"')
  const s = start >= 0 ? start : start2
  if (s < 0) return null

  let depth = 0
  for (let i = s; i < line.length; i++) {
    const ch = line[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        const raw = line.slice(s, i + 1)
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>
          return { raw, parsed }
        } catch {
          return null
        }
      }
    }
  }
  return null
}

/** Slash commands that only work in interactive TTY — handle locally in print mode. */
export function isLocalSlashCommand(prompt: string): boolean {
  const cmd = prompt.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  return cmd === '/help' || cmd === '/status' || cmd === '/clear'
}

function handleLocalSlashCommand(prompt: string, runner: SessionRunner): string | null {
  const parts = prompt.trim().split(/\s+/)
  const cmd = (parts[0] ?? '').toLowerCase()
  if (!cmd.startsWith('/')) return null

  if (cmd === '/help') {
    return [
      'Claude Code Manager help',
      '',
      'This app talks to Claude Code in print/stream-json mode (not the interactive TTY).',
      'Built-in interactive commands like /help and /status are handled here locally.',
      '',
      'Local commands:',
      '  /help     — this message',
      '  /status   — session status in the manager',
      '  /clear    — note: clears only the view hint (transcript stays in Claude)',
      '',
      'Usually work via CLI:',
      '  /init, /compact, /rename, skills, and normal prompts',
      '',
      'Controls:',
      '  Auto-resume — continue after 5h usage limit reset',
      '  Model / Mode — applied on the next Claude turn',
      '  Stop — cancel the current running turn'
    ].join('\n')
  }

  if (cmd === '/status') {
    const s = runner.getState()
    return [
      'Session status',
      `  id:          ${s.sessionId}`,
      `  status:      ${s.status}`,
      `  model:       ${s.model ?? 'default'}`,
      `  mode:        ${s.permissionMode}`,
      `  auto-resume: ${s.autoResume ? 'on' : 'off'}`,
      `  tokens:      ${s.tokensLabel ?? '—'}`,
      `  duration:    ${s.durationLabel ?? '—'}`,
      s.resumeAt ? `  resume at:   ${new Date(s.resumeAt).toLocaleString()}` : null,
      s.lastError ? `  last error:  ${s.lastError}` : null
    ]
      .filter(Boolean)
      .join('\n')
  }

  if (cmd === '/clear') {
    return (
      '/clear is a TUI command and does not wipe Claude’s transcript from this app.\n' +
      'Start a New session for a fresh conversation, or continue with a normal prompt.'
    )
  }

  return null
}

function normalizeAskQuestions(raw: unknown): AskQuestion[] {
  if (!Array.isArray(raw)) return []
  const out: AskQuestion[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const q = item as Record<string, unknown>
    const question = typeof q.question === 'string' ? q.question : ''
    if (!question) continue
    const options: AskQuestion['options'] = []
    if (Array.isArray(q.options)) {
      for (const opt of q.options) {
        if (!opt || typeof opt !== 'object') continue
        const o = opt as Record<string, unknown>
        const label = typeof o.label === 'string' ? o.label : ''
        if (!label) continue
        options.push({
          label,
          description: typeof o.description === 'string' ? o.description : undefined
        })
      }
    }
    out.push({
      question,
      header: typeof q.header === 'string' ? q.header : undefined,
      options,
      multiSelect: Boolean(q.multiSelect)
    })
  }
  return out
}

function formatAskAnswers(answers?: Record<string, string | string[]>): string {
  if (!answers || Object.keys(answers).length === 0) return 'Answered'
  return Object.entries(answers)
    .map(([q, a]) => {
      const value = Array.isArray(a) ? a.join(', ') : a
      const shortQ = q.length > 48 ? `${q.slice(0, 48)}…` : q
      return `${shortQ} → ${value}`
    })
    .join('\n')
}

/** Keep only real selectable model values — drop CLI placeholders. */
function sanitizePreferredModel(raw: string | null | undefined): string | null {
  if (raw == null) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const lower = trimmed.toLowerCase()
  if (
    lower === 'default' ||
    lower === '<synthetic>' ||
    lower === 'synthetic' ||
    lower.includes('synthetic') ||
    lower === 'null' ||
    lower === 'undefined'
  ) {
    return null
  }
  return trimmed
}
