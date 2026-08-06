/**
 * The interactive `claude-manager` session.
 *
 * This is a front-end only: every decision about spawning Claude Code, detecting
 * the 5-hour limit, timing the pause and resuming afterwards lives in
 * {@link SessionManager} / `SessionRunner`, exactly as it does for the desktop
 * app. Settings are read through the same store, so a toggle flipped in the GUI
 * applies to the next turn here and vice versa.
 */

import { existsSync } from 'fs'
import { SessionManager } from '../main/claude/sessionManager'
import {
  getCliPreferences,
  getResumeSettings,
  getSettingsFilePath,
  setCliPreferences,
  setResumeSettings
} from '../main/settingsStore'
import { runClaudeLoginInteractive } from '../main/claude/authService'
import { discoverSlashCommands } from '../main/claude/slashDiscovery'
import { findClaudeExecutable } from '../main/claude/finder'
import type {
  ChatMessage,
  ClaudeSessionInfo,
  PendingUserPrompt,
  SessionEvent,
  SessionRuntimeState
} from '../shared/types'
import {
  DEFAULT_PERMISSION_MODE,
  MORE_MODELS,
  PERMISSION_MODES,
  PRIMARY_MODELS,
  modelPillLabel
} from '../shared/models'
import { filterSlashCommands, type SlashCommand } from '../shared/slashCommands'
import {
  MAX_PREPARE_THRESHOLD,
  MIN_PREPARE_THRESHOLD,
  type ResumeSettings
} from '../shared/resumeStrategy'
import type { CliArgs } from './args'
import { sessionHelpText } from './args'
import { activeLineEditor, promptText, readLine } from './lineEditor'
import { confirm, select } from './prompt'
import {
  formatCountdown,
  relativeTime,
  renderMessage,
  renderResumeSettings,
  renderStatusLine,
  renderToolResult,
  renderUsage,
  shortCwd,
  truncate
} from './render'
import { SYM, Spinner, accent, c } from './ui'

const BUSY_STATUSES = new Set(['running', 'resuming', 'waiting'])
const TRANSCRIPT_TAIL = 12

/**
 * Commands this CLI answers itself. Listed first in the palette so they shadow
 * the Claude Code entries of the same name (`/model`, `/usage`, `/status`, …).
 */
const MANAGER_COMMANDS: SlashCommand[] = [
  { name: '/model', description: 'Change model for this session', hasArgs: true, source: 'local' },
  { name: '/mode', description: 'Change permission mode', hasArgs: true, source: 'local' },
  { name: '/fast', description: 'Toggle fast mode', hasArgs: true, source: 'local' },
  { name: '/auto-resume', description: 'Toggle 5-hour auto-resume for this session', hasArgs: true, source: 'local' },
  { name: '/settings', description: 'Cost control, shared with the desktop app', source: 'local' },
  { name: '/usage', description: 'Plan usage limits (5-hour / weekly)', source: 'local' },
  { name: '/status', description: 'Session, model, limit and login status', source: 'local' },
  { name: '/sessions', description: 'Switch to another session', source: 'local' },
  { name: '/resume', description: 'Resume a session by id', hasArgs: true, source: 'local' },
  { name: '/new', description: 'Start a fresh session here', source: 'local' },
  { name: '/delete', description: 'Delete the current session transcript', source: 'local' },
  { name: '/login', description: 'Sign in to Claude Code', source: 'local' },
  { name: '/verbose', description: 'Toggle tool detail', source: 'local' },
  { name: '/cwd', description: 'Show the working directory', source: 'local' },
  { name: '/clear', description: 'Clear the screen', source: 'local' },
  { name: '/help', description: 'List manager commands', source: 'local' },
  { name: '/exit', description: 'Quit claude-manager', source: 'local' }
]

export class ManagerCli {
  private readonly manager = new SessionManager()
  private readonly spinner = new Spinner()

  private sessionId = ''
  private cwd: string
  private verbose: boolean
  private state: SessionRuntimeState | null = null
  private session: ClaudeSessionInfo | null = null

  private awaitingInput = false
  /** True while a picker owns stdin — output must not redraw the prompt then. */
  private suspended = false
  private exiting = false
  /** stdin reached EOF; remaining queued lines still run before we quit. */
  private inputClosed = false
  private sigintArmed = false
  /** Prompts already answered, so a repeated runtime event cannot re-ask. */
  private answered = new Set<string>()
  /** Resolver for "something changed in the runtime state". */
  private changeSignal: (() => void) | null = null
  /** Lines still to run — piped input arrives all at once. */
  private lineQueue: string[] = []
  private history: string[] = []
  private projectCommands: SlashCommand[] = []

  /**
   * Startup model / mode / fast-mode: an explicit flag wins, otherwise the last
   * choice made in a previous run. Resolved once so every code path agrees.
   */
  private readonly startup: { model: string | null; permissionMode: string; fastMode: boolean }

  constructor(private readonly args: CliArgs) {
    this.cwd = args.cwd
    this.verbose = args.verbose
    const prefs = getCliPreferences()
    this.startup = {
      model: args.model !== null ? args.model : prefs.model,
      permissionMode:
        args.permissionMode !== DEFAULT_PERMISSION_MODE
          ? args.permissionMode
          : prefs.permissionMode ?? DEFAULT_PERMISSION_MODE,
      fastMode: args.fastMode || prefs.fastMode
    }
    this.manager.on('session-event', (event: SessionEvent) => this.onEvent(event))
  }

  // ---------------------------------------------------------------- lifecycle

  async run(): Promise<number> {
    if (!existsSync(this.cwd)) {
      this.out(c.red(`${SYM.cross} Directory does not exist: ${this.cwd}`))
      return 1
    }

    const claude = await findClaudeExecutable()
    if (!claude) {
      this.out(
        c.red(
          `${SYM.cross} Claude Code CLI not found. Install it from https://code.claude.com, ` +
            'or point CLAUDE_CODE_PATH at the executable.'
        )
      )
      return 1
    }

    await this.openInitialSession()

    if (this.args.print !== null) {
      return this.runPrintMode(this.args.print)
    }

    this.printBanner()
    this.projectCommands = safe(() => discoverSlashCommands(this.cwd), [])
    // Drives limit preparation and pause countdowns without a UI polling for us.
    this.manager.startUsagePolling()
    if (!process.stdin.isTTY) await this.readPipedInput()

    if (this.args.initialPrompt) {
      await this.submit(this.args.initialPrompt)
    }

    await this.loop()
    await this.shutdown()
    return 0
  }

  private async shutdown(): Promise<void> {
    this.spinner.stop()
    if (process.stdin.isTTY) process.stdin.setRawMode(false)
    process.stdin.pause()
    await this.manager.dispose()
  }

  // ------------------------------------------------------------ session setup

  private async openInitialSession(): Promise<void> {
    const target = await this.resolveStartSession()
    if (target) {
      this.session = target
      this.sessionId = target.sessionId
      this.state = await this.manager.openSession(target, this.args.autoResume)
      await this.applyStartupSettings()
      await this.printTranscriptTail(target)
      return
    }

    this.state = await this.manager.newSession({
      cwd: this.cwd,
      model: this.startup.model ?? undefined,
      permissionMode: this.startup.permissionMode
    })
    this.sessionId = this.state.sessionId
    await this.applyStartupSettings()
  }

  /** Which existing session `--continue` / `--resume` should attach to, if any. */
  private async resolveStartSession(): Promise<ClaudeSessionInfo | null> {
    if (this.args.resume) {
      const all = await this.manager.listSessions()
      const found = all.find((s) => s.sessionId === this.args.resume)
      if (!found) {
        this.out(c.yellow(`${SYM.warn} No session with id ${this.args.resume} — starting a new one.`))
        return null
      }
      return found
    }

    if (this.args.resume === '') {
      const here = await this.manager.listSessionsForCwd(this.cwd)
      const pool = here.length > 0 ? here : await this.manager.listSessions()
      return this.pickSession(pool)
    }

    if (this.args.continueLast) {
      const here = await this.manager.listSessionsForCwd(this.cwd)
      if (here.length === 0) {
        this.out(c.gray(`${SYM.system} No previous session in this directory — starting a new one.`))
        return null
      }
      return here[0]!
    }

    return null
  }

  /**
   * Settings the manager only applies through its own setters. A stored model
   * beats the one recorded in a resumed transcript: it was chosen deliberately.
   */
  private async applyStartupSettings(): Promise<void> {
    if (this.startup.model !== null) {
      this.state = await this.manager.setModel(this.sessionId, this.startup.model)
    }
    this.state = this.manager.setPermissionMode(this.sessionId, this.startup.permissionMode)
    if (this.startup.fastMode) this.state = await this.manager.setFastMode(this.sessionId, true)
    this.state = await this.manager.setAutoResume(this.sessionId, this.args.autoResume)
  }

  private async printTranscriptTail(session: ClaudeSessionInfo): Promise<void> {
    let messages: ChatMessage[] = []
    try {
      messages = await this.manager.getTranscript(session.sessionId, session.transcriptPath)
    } catch {
      return
    }
    const tail = messages.slice(-TRANSCRIPT_TAIL)
    if (tail.length === 0) return
    this.out(c.gray(`${SYM.system} Resuming “${truncate(session.title, 60)}” — last ${tail.length} messages:\n`))
    for (const message of tail) {
      const line = renderMessage(message, false)
      if (line) this.out(line)
      if (message.tool?.output) this.out(renderToolResult(message.tool.output, Boolean(message.tool.outputIsError), false))
    }
    this.out('')
  }

  private printBanner(): void {
    const state = this.state
    const bits = [
      accent(modelPillLabel(state?.model ?? this.startup.model)),
      c.gray(state?.permissionMode ?? this.startup.permissionMode),
      state?.autoResume ? c.cyan('auto-resume on') : c.gray('auto-resume off')
    ]
    this.out(`${accent('✻')} ${c.bold('Claude Code Manager')} ${c.gray(shortCwd(this.cwd))}`)
    this.out(`  ${bits.join(c.gray(` ${SYM.bullet} `))}`)
    this.out(c.gray(`  /help for manager commands · Esc stops a turn · Ctrl+C twice exits`))
    this.out('')
  }

  // ------------------------------------------------------------- one-shot -p

  private async runPrintMode(prompt: string): Promise<number> {
    try {
      await this.manager.sendPrompt({ sessionId: this.sessionId, prompt, cwd: this.cwd })
    } catch (e) {
      this.out(c.red(`${SYM.cross} ${errorText(e)}`))
      await this.shutdown()
      return 1
    }

    // Auto-resume can span hours; in print mode that is the caller's choice to make.
    while (this.isBusy() || this.pendingUnanswered()) {
      const pending = this.state?.pendingPrompt
      if (pending && !this.answered.has(pending.requestId)) {
        await this.answerPendingPrompt(pending)
        continue
      }
      if (this.state?.status === 'paused_limit' && !this.args.autoResume) break
      await this.waitForChange(500)
    }

    const failed = this.state?.status === 'error'
    if (failed && this.state?.lastError) this.out(c.red(`${SYM.cross} ${this.state.lastError}`))
    await this.shutdown()
    return failed ? 1 : 0
  }

  // ------------------------------------------------------------------- input

  /**
   * Piped input has no prompt and no editing — read it once, up front, and let
   * the loop drain it. Only a real terminal gets the interactive editor.
   */
  private async readPipedInput(): Promise<void> {
    const chunks: string[] = []
    await new Promise<void>((resolve) => {
      process.stdin.setEncoding('utf8')
      process.stdin.on('data', (chunk: string) => chunks.push(chunk))
      process.stdin.on('end', () => resolve())
      process.stdin.on('error', () => resolve())
      process.stdin.resume()
    })
    this.lineQueue = chunks.join('').split(/\r?\n/)
    this.inputClosed = true
  }

  /** Every slash command the palette offers: manager, Claude Code, project skills. */
  private paletteCommands(): SlashCommand[] {
    const seen = new Set<string>()
    const out: SlashCommand[] = []
    for (const cmd of [...MANAGER_COMMANDS, ...this.projectCommands, ...filterSlashCommands('/')]) {
      const key = cmd.name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(cmd)
    }
    return out
  }

  /**
   * Filterable `/` menu. The choice is handed back as prefill rather than run, so
   * arguments can still be typed after it.
   */
  private async openCommandPalette(): Promise<string> {
    const commands = this.paletteCommands()
    const result = await this.withPicker(() =>
      select({
        title: 'Commands',
        options: commands.map((cmd) => ({
          label: cmd.name,
          description: cmd.description,
          hint: cmd.source === 'local' ? 'manager' : cmd.source === 'skill' ? 'project' : undefined
        })),
        filterable: true,
        initialQuery: '/',
        closeOnEmptyQuery: true
      })
    )

    if (result.cancelled) return ''
    const picked = commands[result.indices[0]!]
    if (!picked) return ''
    return picked.hasArgs ? `${picked.name} ` : picked.name
  }

  /**
   * Hand stdin to a picker and take it back afterwards.
   *
   * Nothing else may be reading while a picker is open: `stream.pause()` works on
   * the whole stream rather than per listener, so a second reader would see the
   * same keystrokes. The line editor is never alive at the same time as a picker.
   */
  private async withPicker<T>(fn: () => Promise<T>): Promise<T> {
    this.suspended = true
    try {
      return await fn()
    } finally {
      this.suspended = false
    }
  }

  private async loop(): Promise<void> {
    let prefill = ''

    while (!this.exiting) {
      if (this.lineQueue.length > 0) {
        const queued = this.lineQueue.shift()!.trim()
        if (queued) {
          this.sigintArmed = false
          await this.submit(queued)
        }
        continue
      }
      if (this.inputClosed || !process.stdin.isTTY) break

      this.awaitingInput = true
      const outcome = await readLine({
        prompt: promptText(),
        prefill,
        history: this.history,
        paletteOnSlash: true
      })
      this.awaitingInput = false
      prefill = ''

      if (outcome.kind === 'eof') break
      if (outcome.kind === 'interrupt') {
        this.onSigint()
        continue
      }
      if (outcome.kind === 'palette') {
        prefill = await this.openCommandPalette()
        continue
      }

      const input = outcome.text.trim()
      if (!input) continue
      this.sigintArmed = false
      this.remember(input)
      await this.submit(input)
    }
  }

  private remember(input: string): void {
    if (this.history[this.history.length - 1] === input) return
    this.history.push(input)
    if (this.history.length > 200) this.history.shift()
  }

  private async submit(input: string): Promise<void> {
    if (input.startsWith('/')) {
      const handled = await this.handleManagerCommand(input)
      if (handled) return
    }
    await this.runTurn(() =>
      this.manager.sendPrompt({ sessionId: this.sessionId, prompt: input, cwd: this.cwd })
    )
  }

  // -------------------------------------------------------------------- turn

  private isBusy(): boolean {
    return Boolean(this.state && BUSY_STATUSES.has(this.state.status))
  }

  private pendingUnanswered(): boolean {
    const pending = this.state?.pendingPrompt
    return Boolean(pending && !this.answered.has(pending.requestId))
  }

  /**
   * Send something and stay out of the way until the turn is over — streaming
   * output, answering permission prompts, and letting Esc cancel.
   */
  private async runTurn(send: () => Promise<void>): Promise<void> {
    let releaseKeys = this.watchTurnKeys()
    this.spinner.start('working…')
    try {
      await send()
    } catch (e) {
      this.spinner.stop()
      releaseKeys()
      this.reportSendFailure(e)
      return
    }

    try {
      while (this.isBusy() || this.pendingUnanswered()) {
        const pending = this.state?.pendingPrompt
        if (pending && !this.answered.has(pending.requestId)) {
          this.spinner.stop()
          releaseKeys()
          await this.answerPendingPrompt(pending)
          releaseKeys = this.watchTurnKeys()
          this.spinner.start(this.state?.thinkingLabel ?? 'working…')
          continue
        }
        this.spinner.setLabel(this.state?.thinkingLabel ?? 'working…')
        await this.waitForChange(400)
      }
    } finally {
      this.spinner.stop()
      releaseKeys()
    }

    if (this.state) this.out(renderStatusLine(this.state, this.cwd))
  }

  private reportSendFailure(e: unknown): void {
    const message = errorText(e)
    if (this.state?.status === 'paused_limit' && this.state.resumeAt) {
      const when = formatCountdown(this.state.resumeAt)
      this.out(
        c.yellow(
          `${SYM.warn} Paused on the 5-hour limit. ` +
            (this.state.autoResume
              ? `Auto-resume continues in ${when} — leave this running.`
              : `Resets in ${when}. Turn auto-resume on with /auto-resume on.`)
        )
      )
      return
    }
    this.out(c.red(`${SYM.cross} ${message}`))
  }

  /** Esc cancels the turn; Ctrl+C behaves like the readline SIGINT would. */
  private watchTurnKeys(): () => void {
    if (!process.stdin.isTTY) return () => undefined
    const onData = (buf: Buffer): void => {
      const key = buf.toString()
      if (key === '\u001b') {
        void this.cancelTurn()
      } else if (key === '\u0003') {
        this.onSigint()
      }
    }
    process.stdin.resume()
    process.stdin.setRawMode(true)
    process.stdin.on('data', onData)
    return () => {
      process.stdin.off('data', onData)
      if (process.stdin.isTTY) process.stdin.setRawMode(false)
      process.stdin.pause()
    }
  }

  private async cancelTurn(): Promise<void> {
    if (!this.isBusy()) return
    this.spinner.setLabel('stopping…')
    const next = await this.manager.cancelTurn(this.sessionId)
    if (next) this.state = next
  }

  private onSigint(): void {
    if (this.isBusy()) {
      void this.cancelTurn()
      return
    }
    if (this.sigintArmed) {
      this.exiting = true
      this.out('')
      return
    }
    this.sigintArmed = true
    this.out(c.gray('  (press Ctrl+C again to exit)'))
  }

  private waitForChange(timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.changeSignal = null
        resolve()
      }, timeoutMs)
      this.changeSignal = () => {
        clearTimeout(timer)
        this.changeSignal = null
        resolve()
      }
    })
  }

  // ------------------------------------------------------------------ events

  private onEvent(event: SessionEvent): void {
    switch (event.type) {
      case 'runtime': {
        if (!this.ownsSession(event.state.sessionId)) return
        const previous = this.state?.status
        this.state = event.state
        this.reportBackgroundTransition(previous, event.state)
        this.changeSignal?.()
        return
      }
      case 'session-remapped':
        if (event.from !== this.sessionId) return
        this.sessionId = event.to
        this.state = event.state
        this.changeSignal?.()
        return
      case 'message': {
        if (!this.ownsSession(event.sessionId)) return
        // The terminal already echoed what the user typed.
        if (event.message.role === 'user') return
        const line = renderMessage(event.message, this.verbose)
        if (line) this.out(line)
        return
      }
      case 'tool': {
        if (!this.ownsSession(event.sessionId)) return
        const line = renderMessage(event.message, this.verbose)
        if (line) this.out(line)
        return
      }
      case 'tool-result':
        if (!this.ownsSession(event.sessionId)) return
        if (this.verbose || event.isError) {
          this.out(renderToolResult(event.output, event.isError, this.verbose))
        }
        return
      case 'auth-failed':
        this.out(c.red(`${SYM.cross} ${event.message}`))
        this.out(c.gray('  Run /login to sign in to Claude Code again.'))
        return
      case 'log':
        if (this.verbose) this.out(c.gray(`  ${event.text}`))
        return
      default:
        return
    }
  }

  /** Events are broadcast for every runner; only this session's are ours. */
  private ownsSession(sessionId: string): boolean {
    return !this.sessionId || sessionId === this.sessionId
  }

  /**
   * A limit pause and the auto-resume that follows it happen on the manager's own
   * timer, hours after the user last typed. `runTurn` is not on the stack then, so
   * the closing status line has to be printed from here instead.
   */
  private reportBackgroundTransition(
    previous: SessionRuntimeState['status'] | undefined,
    next: SessionRuntimeState
  ): void {
    if (!this.awaitingInput) return

    // A background turn can also stop on a permission request. Nothing is waiting
    // on it here, so it would hang until answered — take over the prompt line.
    if (this.pendingUnanswered() && !this.suspended) {
      void this.answerWhileIdle()
      return
    }

    if (previous === next.status) return

    if (next.status === 'paused_limit' && next.resumeAt) {
      this.out(
        c.yellow(
          `${SYM.warn} Paused on the 5-hour limit — ` +
            (next.autoResume
              ? `continuing in ${formatCountdown(next.resumeAt)}.`
              : `resets in ${formatCountdown(next.resumeAt)}. Run /auto-resume on to continue automatically.`)
        )
      )
      return
    }

    const wasBusy = previous ? BUSY_STATUSES.has(previous) : false
    if (wasBusy && !BUSY_STATUSES.has(next.status)) {
      this.out(renderStatusLine(next, this.cwd))
    }
  }

  // ---------------------------------------------------------------- prompting

  /**
   * Answer a prompt raised by a turn nobody is awaiting (auto-resume). The input
   * line is handed to the picker and put back afterwards.
   */
  private async answerWhileIdle(): Promise<void> {
    const pending = this.state?.pendingPrompt
    if (!pending || this.answered.has(pending.requestId)) return
    await this.answerPendingPrompt(pending)
  }

  private async answerPendingPrompt(pending: PendingUserPrompt): Promise<void> {
    this.answered.add(pending.requestId)
    this.suspended = true
    try {
      if (pending.kind === 'ask_user_question') {
        await this.answerQuestions(pending)
      } else {
        await this.answerPermission(pending)
      }
    } finally {
      this.suspended = false
    }
  }

  private async answerQuestions(
    pending: Extract<PendingUserPrompt, { kind: 'ask_user_question' }>
  ): Promise<void> {
    const answers: Record<string, string | string[]> = {}

    for (const question of pending.questions) {
      const result = await select({
        title: question.question,
        subtitle: question.header ?? pending.title ?? null,
        options: question.options.map((opt) => ({ label: opt.label, description: opt.description })),
        multi: Boolean(question.multiSelect)
      })
      if (result.cancelled) {
        this.respond({ requestId: pending.requestId, behavior: 'deny', message: 'Cancelled by user' })
        return
      }
      const labels = result.indices.map((i) => question.options[i]?.label ?? '').filter(Boolean)
      answers[question.question] = question.multiSelect ? labels : labels[0] ?? ''
    }

    this.respond({ requestId: pending.requestId, behavior: 'allow', answers })
  }

  private async answerPermission(
    pending: Extract<PendingUserPrompt, { kind: 'permission' }>
  ): Promise<void> {
    // Without a terminal there is nobody to ask, and silently allowing would turn
    // `-p` / piped input into an unattended approval. `--permission-mode` is the
    // deliberate way to grant that.
    if (!process.stdin.isTTY) {
      this.out(
        c.yellow(
          `${SYM.warn} ${pending.toolName} needs approval, but there is no terminal to ask in — denied. ` +
            'Re-run interactively, or pass --permission-mode to decide up front.'
        )
      )
      this.respond({
        requestId: pending.requestId,
        behavior: 'deny',
        message: 'No interactive terminal available to approve this action'
      })
      return
    }

    const detail = safe(() => JSON.stringify(pending.input, null, 2), '')
    const result = await select({
      title: `${pending.displayName ?? pending.toolName} wants to run`,
      subtitle: pending.description ?? truncate(detail.replace(/\s+/g, ' '), 100),
      options: [
        { label: 'Allow', description: 'Run it and continue' },
        { label: 'Deny', description: 'Skip it and tell Claude why' }
      ]
    })

    if (result.cancelled || result.indices[0] === 1) {
      this.respond({
        requestId: pending.requestId,
        behavior: 'deny',
        message: 'User denied this action'
      })
      return
    }
    this.respond({ requestId: pending.requestId, behavior: 'allow' })
  }

  private respond(decision: Parameters<SessionManager['respondToPrompt']>[1]): void {
    try {
      const next = this.manager.respondToPrompt(this.sessionId, decision)
      if (next) this.state = next
    } catch (e) {
      this.out(c.red(`${SYM.cross} ${errorText(e)}`))
    }
  }

  // ------------------------------------------------------------- commands

  /** @returns true when the manager handled it and Claude should not see it. */
  private async handleManagerCommand(input: string): Promise<boolean> {
    const [rawCmd, ...rest] = input.split(/\s+/)
    const cmd = (rawCmd ?? '').toLowerCase()
    const arg = rest.join(' ').trim()

    switch (cmd) {
      case '/help':
        this.out(sessionHelpText())
        return true

      case '/exit':
      case '/quit':
        this.exiting = true
        return true

      case '/clear':
        process.stdout.write('\u001b[2J\u001b[H')
        this.printBanner()
        return true

      case '/cwd':
        this.out(c.gray(`  ${this.cwd}`))
        return true

      case '/verbose':
        this.verbose = !this.verbose
        this.out(c.gray(`  tool detail ${this.verbose ? 'on' : 'off'}`))
        return true

      case '/model':
        await this.changeModel(arg)
        return true

      case '/mode':
      case '/permission-mode':
        await this.changeMode(arg)
        return true

      case '/fast':
        this.state = await this.manager.setFastMode(this.sessionId, parseToggle(arg, !this.state?.fastMode))
        this.startup.fastMode = this.state.fastMode
        setCliPreferences({ fastMode: this.state.fastMode })
        this.out(c.gray(`  fast mode ${this.state.fastMode ? 'on' : 'off'}`))
        return true

      case '/auto-resume':
      case '/autoresume':
        this.state = await this.manager.setAutoResume(
          this.sessionId,
          parseToggle(arg, !this.state?.autoResume)
        )
        this.out(
          this.state.autoResume
            ? c.cyan(`  auto-resume on — this session continues itself after the 5-hour limit resets`)
            : c.gray('  auto-resume off')
        )
        return true

      case '/settings':
        await this.editResumeSettings()
        return true

      case '/usage':
        await this.showUsage()
        return true

      case '/status':
        await this.showStatus()
        return true

      case '/login':
        await this.login()
        return true

      case '/sessions':
        await this.switchSession()
        return true

      case '/resume':
        await this.resumeById(arg)
        return true

      case '/new':
        await this.startNewSession()
        return true

      case '/delete':
        await this.deleteCurrentSession()
        return true

      default:
        // /compact, /init, /review … belong to Claude Code.
        return false
    }
  }

  private async changeModel(arg: string): Promise<void> {
    if (arg) {
      this.state = await this.manager.setModel(this.sessionId, arg === 'default' ? null : arg)
      this.rememberModel()
      this.out(c.gray(`  model → ${modelPillLabel(this.state.model)}`))
      return
    }
    const options = [...PRIMARY_MODELS, ...MORE_MODELS]
    const current = options.findIndex((m) => m.value === (this.state?.model ?? ''))
    const result = await this.withPicker(() =>
      select({
      title: 'Model',
      subtitle: 'Applied on the next turn — the running process is recycled once it is idle.',
      options: options.map((m) => ({
        label: m.label,
        description: m.badge,
        hint: m.shortcut ? `[${m.shortcut}]` : undefined
      })),
        initial: current >= 0 ? [current] : [0]
      })
    )
    if (result.cancelled) return
    const picked = options[result.indices[0]!]!
    this.state = await this.manager.setModel(this.sessionId, picked.value || null)
    this.rememberModel()
    this.out(c.gray(`  model → ${modelPillLabel(this.state.model)}`))
  }

  /** Keep the choice for the next `claude-manager` run. */
  private rememberModel(): void {
    this.startup.model = this.state?.model ?? null
    setCliPreferences({ model: this.startup.model })
  }

  private async changeMode(arg: string): Promise<void> {
    if (arg) {
      this.state = this.manager.setPermissionMode(this.sessionId, arg)
      this.rememberMode()
      this.out(c.gray(`  permission mode → ${this.state.permissionMode}`))
      return
    }
    const current = PERMISSION_MODES.findIndex((m) => m.value === this.state?.permissionMode)
    const result = await this.withPicker(() =>
      select({
        title: 'Permission mode',
        options: PERMISSION_MODES.map((m) => ({ label: m.label, description: m.description })),
        initial: current >= 0 ? [current] : [0]
      })
    )
    if (result.cancelled) return
    this.state = this.manager.setPermissionMode(
      this.sessionId,
      PERMISSION_MODES[result.indices[0]!]!.value
    )
    this.rememberMode()
    this.out(c.gray(`  permission mode → ${this.state.permissionMode}`))
  }

  private rememberMode(): void {
    this.startup.permissionMode = this.state?.permissionMode ?? DEFAULT_PERMISSION_MODE
    setCliPreferences({ permissionMode: this.startup.permissionMode })
  }

  /**
   * The cost-control options live in the shared settings file, so this edits the
   * same record the desktop app's settings panel writes.
   */
  private async editResumeSettings(): Promise<void> {
    await this.withPicker(async () => {
      for (;;) {
        const settings = getResumeSettings()
        this.out(renderResumeSettings(settings))
        const result = await select({
          title: 'Change which setting?',
          subtitle: `shared with the desktop app · ${getSettingsFilePath()}`,
          options: [
            { label: `auto-compact: ${onOff(settings.autoCompact)}` },
            { label: `handoff-resume: ${onOff(settings.handoffResume)}` },
            { label: `skip-when-complete: ${onOff(settings.skipWhenComplete)}` },
            { label: `threshold: ${settings.prepareThreshold}%`, description: 'step by 5%' },
            { label: 'Done' }
          ]
        })
        if (result.cancelled) return
        const patch = this.settingsPatch(result.indices[0]!, settings)
        if (!patch) return
        setResumeSettings(patch)
      }
    })
  }

  private settingsPatch(choice: number, settings: ResumeSettings): Partial<ResumeSettings> | null {
    switch (choice) {
      case 0:
        return { autoCompact: !settings.autoCompact }
      case 1:
        return { handoffResume: !settings.handoffResume }
      case 2:
        return { skipWhenComplete: !settings.skipWhenComplete }
      case 3: {
        const next = settings.prepareThreshold + 5
        return {
          prepareThreshold: next > MAX_PREPARE_THRESHOLD ? MIN_PREPARE_THRESHOLD : next
        }
      }
      default:
        return null
    }
  }

  private async showUsage(): Promise<void> {
    this.out(c.gray('  fetching plan usage…'))
    const snap = await this.manager.getUsage(true)
    this.out(renderUsage(snap))
  }

  private async showStatus(): Promise<void> {
    const state = this.state
    const auth = await this.manager.getAuthStatus()
    const claude = await this.manager.findClaude()
    const lines = [
      c.bold('Session'),
      `  id            ${c.gray(this.sessionId)}`,
      `  cwd           ${c.gray(this.cwd)}`,
      `  status        ${state?.status ?? 'idle'}`,
      `  model         ${modelPillLabel(state?.model)}`,
      `  mode          ${state?.permissionMode ?? DEFAULT_PERMISSION_MODE}`,
      `  fast mode     ${onOff(Boolean(state?.fastMode))}`,
      `  auto-resume   ${onOff(Boolean(state?.autoResume))}`,
      state?.tokensLabel ? `  tokens        ${state.tokensLabel}` : null,
      state?.resumeAt ? `  resumes in    ${formatCountdown(state.resumeAt)}` : null,
      state?.lastError ? `  last error    ${c.red(state.lastError)}` : null,
      '',
      c.bold('Claude Code'),
      `  executable    ${c.gray(claude ?? 'not found')}`,
      `  signed in     ${auth.loggedIn ? c.green('yes') : c.red('no')}${auth.authMethod ? c.gray(` (${auth.authMethod})`) : ''}`,
      auth.message ? `  note          ${c.gray(auth.message)}` : null,
      '',
      c.bold('Shared settings'),
      `  file          ${c.gray(getSettingsFilePath())}`
    ].filter((l): l is string => l !== null)
    this.out(lines.join('\n'))
    this.out(renderResumeSettings(getResumeSettings()))
  }

  private async login(): Promise<void> {
    this.suspended = true
    this.out(c.gray('  Starting Claude Code sign-in — follow the prompts below.'))
    const result = await runClaudeLoginInteractive()
    this.suspended = false
    this.out(result.ok ? c.green(`${SYM.check} ${result.message}`) : c.red(`${SYM.cross} ${result.message}`))
  }

  private async switchSession(): Promise<void> {
    const here = await this.manager.listSessionsForCwd(this.cwd)
    const pool = here.length > 0 ? here : await this.manager.listSessions()
    const picked = await this.pickSession(pool)
    if (picked) await this.attachSession(picked)
  }

  private async pickSession(sessions: ClaudeSessionInfo[]): Promise<ClaudeSessionInfo | null> {
    if (sessions.length === 0) {
      this.out(c.gray(`${SYM.system} No Claude Code sessions found.`))
      return null
    }
    const shown = sessions.slice(0, 25)
    const result = await this.withPicker(() =>
      select({
      title: 'Resume session',
      subtitle: `${shown.length} of ${sessions.length} sessions`,
      options: shown.map((s) => ({
        label: truncate(s.title, 60),
        description: `${s.lastActivity ? relativeTime(s.lastActivity) : 'unknown'} · ${shortCwd(s.cwd)}${
          s.gitBranch ? ` · ${s.gitBranch}` : ''
        }`
        }))
      })
    )
    return result.cancelled ? null : shown[result.indices[0]!] ?? null
  }

  private async attachSession(session: ClaudeSessionInfo): Promise<void> {
    if (this.sessionId) await this.manager.closeSession(this.sessionId)
    this.answered.clear()
    this.session = session
    this.sessionId = session.sessionId
    this.cwd = session.cwd || this.cwd
    this.state = await this.manager.openSession(session, this.args.autoResume)
    await this.applyStartupSettings()
    await this.printTranscriptTail(session)
  }

  private async resumeById(id: string): Promise<void> {
    if (!id) {
      await this.switchSession()
      return
    }
    const all = await this.manager.listSessions()
    const found = all.find((s) => s.sessionId === id || s.sessionId.startsWith(id))
    if (!found) {
      this.out(c.yellow(`${SYM.warn} No session matching ${id}.`))
      return
    }
    await this.attachSession(found)
  }

  private async startNewSession(): Promise<void> {
    if (this.sessionId) await this.manager.closeSession(this.sessionId)
    this.answered.clear()
    this.session = null
    this.state = await this.manager.newSession({
      cwd: this.cwd,
      model: this.state?.model ?? this.startup.model ?? undefined,
      permissionMode: this.state?.permissionMode ?? this.startup.permissionMode
    })
    this.sessionId = this.state.sessionId
    await this.applyStartupSettings()
    this.out(c.gray(`${SYM.system} New session in ${shortCwd(this.cwd)}.`))
  }

  private async deleteCurrentSession(): Promise<void> {
    const session = this.session
    if (!session) {
      this.out(c.gray('  Nothing to delete — this session has no transcript on disk yet.'))
      return
    }
    const ok = await this.withPicker(() =>
      confirm(`Delete “${truncate(session.title, 50)}” and its transcript?`)
    )
    if (!ok) return
    await this.manager.deleteSession(session)
    this.out(c.gray(`${SYM.system} Deleted. Starting a new session.`))
    this.sessionId = ''
    await this.startNewSession()
  }

  // ------------------------------------------------------------------ output

  /**
   * Single exit for everything printed: erases the spinner and the prompt line so
   * streamed output never lands on top of them, then puts the prompt back.
   */
  private out(text: string): void {
    // A turn can print while the user is mid-sentence at the prompt (auto-resume
    // lands hours later): lift the input line, print, then put it back untouched.
    const editor = this.suspended ? null : activeLineEditor()
    this.spinner.withPaused(() => {
      editor?.erase()
      process.stdout.write(text.endsWith('\n') ? text : `${text}\n`)
      editor?.redraw()
    })
  }
}

function onOff(value: boolean): string {
  return value ? c.green('on') : c.gray('off')
}

function parseToggle(arg: string, fallback: boolean): boolean {
  const a = arg.trim().toLowerCase()
  if (['on', 'true', '1', 'yes'].includes(a)) return true
  if (['off', 'false', '0', 'no'].includes(a)) return false
  return fallback
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

