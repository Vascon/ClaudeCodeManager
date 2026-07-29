import { ChildProcessWithoutNullStreams, spawn } from 'child_process'
import { EventEmitter } from 'events'
import type {
  ChatMessage,
  RateLimitInfo,
  SessionRuntimeState,
  SessionStatus
} from '../../shared/types'
import { findClaudeExecutable } from './finder'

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
}

export class SessionRunner extends EventEmitter {
  sessionId: string
  private process: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private status: SessionStatus = 'idle'
  private autoResume: boolean
  private model: string | null = null
  private permissionMode: string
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

  constructor(sessionId: string, opts: RunnerOptions) {
    super()
    this.sessionId = sessionId
    this.cwd = opts.cwd
    this.permissionMode = opts.permissionMode ?? 'acceptEdits'
    this.autoResume = opts.autoResume ?? false
    this.model = opts.model ?? null
  }

  getState(): SessionRuntimeState {
    return {
      sessionId: this.sessionId,
      status: this.status,
      autoResume: this.autoResume,
      model: this.model,
      permissionMode: this.permissionMode,
      tokensLabel: this.tokensLabel,
      durationLabel: this.durationLabel,
      thinkingLabel: this.thinkingLabel,
      rateLimit: this.rateLimit,
      resumeAt: this.resumeAt?.toISOString() ?? null,
      lastError: this.lastError
    }
  }

  setAutoResume(enabled: boolean): void {
    this.autoResume = enabled
    if (!enabled) {
      this.clearResumeTimer()
      if (this.status === 'paused_limit') {
        this.status = 'idle'
      }
    }
    this.emitRuntime()
  }

  setModel(model: string | null): void {
    this.model = model && model.trim() ? model.trim() : null
    this.emitRuntime()
  }

  setPermissionMode(mode: string): void {
    this.permissionMode = mode || 'acceptEdits'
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
      this.permissionMode
    ]

    if (opts.resume) {
      args.push('--resume', this.sessionId)
    }

    if (this.model) {
      args.push('--model', this.model)
    }

    this.status = opts.isLimitResume ? 'resuming' : 'running'
    this.startedAt = Date.now()
    this.lastError = null
    this.pendingResumePrompt = Boolean(opts.isLimitResume)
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

  isAlive(): boolean {
    return Boolean(this.process && !this.process.killed && this.process.exitCode === null)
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
    await this.stopProcess()
    this.cancelling = false
    this.status = 'idle'
    this.thinkingLabel = null
    this.lastError = null
    this.emit('message', {
      id: `cancel-${Date.now()}`,
      role: 'system',
      text: 'Stopped.',
      timestamp: new Date().toISOString(),
      meta: 'cancelled'
    } satisfies ChatMessage)
    this.emitRuntime()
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

    if (type === 'rate_limit_event') {
      this.handleRateLimit(obj)
      return
    }

    if (type === 'system' && obj.subtype === 'init') {
      if (typeof obj.session_id === 'string' && obj.session_id !== this.sessionId) {
        const previous = this.sessionId
        this.sessionId = obj.session_id
        this.emit('session-id', obj.session_id, previous)
      }
      if (typeof obj.model === 'string') this.model = obj.model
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
        this.emit('tool', {
          id: String(obj.uuid ?? `tool-${Date.now()}`),
          role: 'tool',
          text: text || `Used ${toolUse.name}`,
          timestamp: new Date().toISOString(),
          toolName: toolUse.name,
          meta: `Used ${toolUse.name}`
        } satisfies ChatMessage)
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
        if (isError) this.lastError = resultText || 'Claude returned an error'
      }
      this.emitRuntime()
    }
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
    for (const re of LIMIT_PATTERNS) {
      if (re.test(text)) {
        // Try parse reset time from text
        const resetMatch =
          text.match(/resets?\s+(?:at\s+)?(\d{1,2}:\d{2}\s*(?:am|pm)?)/i) ||
          text.match(/resets?\s+(\d{1,2}\s*(?:am|pm))/i) ||
          text.match(/try again at\s+(\d{1,2}:\d{2}\s*(?:am|pm)?)/i)

        let resetsAt: number | null = null
        if (resetMatch?.[1]) {
          resetsAt = parseClockToTimestamp(resetMatch[1])
        }

        // Default: assume ~5h window if unknown — wait until next round hour + buffer is risky;
        // use 5 hours from now as last resort only when hard limit language is present
        const hard =
          /hit your|limit reached|5[\s-]?hour|weekly limit|usage limit/i.test(text) &&
          !/approaching/i.test(text)

        if (hard) {
          if (!resetsAt) {
            // Prefer waiting for a clearer signal; use 5h fallback
            resetsAt = Date.now() + 5 * 60 * 60 * 1000
          }
          this.enterLimitPause({
            status: 'rejected',
            resetsAt,
            rateLimitType: 'five_hour',
            raw: { source: 'text', text: text.slice(0, 500) }
          })
        }
        break
      }
    }
  }

  private enterLimitPause(info: RateLimitInfo): void {
    this.rateLimit = info
    this.status = 'paused_limit'
    this.thinkingLabel = 'paused — usage limit'

    const base = info.resetsAt && info.resetsAt > Date.now() ? info.resetsAt : Date.now() + 5 * 60 * 60 * 1000
    // 90–120s safety buffer
    const bufferMs = 90_000 + Math.floor(Math.random() * 30_000)
    this.resumeAt = new Date(base + bufferMs)

    this.emit('message', {
      id: `limit-${Date.now()}`,
      role: 'system',
      text: this.autoResume
        ? `5-hour usage limit reached. Auto-resume is ON — will continue at ${this.resumeAt.toLocaleString()} (includes ~1–2 min buffer).`
        : `5-hour usage limit reached. Auto-resume is OFF. Enable the tab icon to continue automatically after reset.`,
      timestamp: new Date().toISOString(),
      meta: 'limit'
    } satisfies ChatMessage)

    // Stop current process — nothing useful until reset
    void this.stopProcess()

    if (this.autoResume) {
      this.scheduleResume()
    }
    this.emitRuntime()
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
      this.status = 'error'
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
