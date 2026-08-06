/**
 * Renders the shared session types for a terminal.
 *
 * Everything here consumes the same {@link ChatMessage} / {@link SessionRuntimeState}
 * objects the GUI renders, so the two front-ends can never drift on what a tool
 * call, a limit pause or a usage window actually says.
 */

import type {
  ChatMessage,
  ClaudeSessionInfo,
  ClaudeUsageSnapshot,
  ClaudeUsageWindow,
  SessionRuntimeState
} from '../shared/types'
import { modelPillLabel } from '../shared/models'
import type { ResumeSettings } from '../shared/resumeStrategy'
import { SYM, accent, c, indentBlock, termWidth, wrapText } from './ui'

const GUTTER = '  '

/** Bold **text**, `code` and headings — the little that reads better in a terminal. */
function inlineMarkdown(text: string): string {
  return text
    .replace(/`([^`\n]+)`/g, (_m, code: string) => accent(code))
    .replace(/\*\*([^*\n]+)\*\*/g, (_m, bold: string) => c.bold(bold))
    .replace(/^(#{1,6})\s+(.*)$/gm, (_m, _h: string, title: string) => c.bold(title))
}

export function renderAssistant(text: string): string {
  return `${accent(SYM.assistant)} ${inlineMarkdown(wrapText(text, '', termWidth()).replace(/\n/g, `\n${GUTTER}`))}`
}

export function renderUser(text: string): string {
  return `${c.gray(SYM.user)} ${c.gray(wrapText(text, '').replace(/\n/g, `\n${GUTTER}`))}`
}

export function renderSystem(message: ChatMessage): string {
  const body = wrapText(message.text, '').replace(/\n/g, `\n${GUTTER}`)
  switch (message.meta) {
    case 'error':
      return `${c.red(SYM.cross)} ${c.red(body)}`
    case 'limit':
    case 'prepare':
      return `${c.yellow(SYM.warn)} ${c.yellow(body)}`
    case 'resume':
    case 'resume-skipped':
      return `${c.cyan(SYM.system)} ${c.cyan(body)}`
    default:
      return `${c.gray(SYM.system)} ${c.gray(body)}`
  }
}

/**
 * One collapsed row per tool call, mirroring the GUI: name, one-line summary, and
 * a short output preview once the result arrives.
 */
export function renderToolCall(message: ChatMessage, verbose: boolean): string {
  const tool = message.tool
  const name = tool?.name ?? message.toolName ?? 'Tool'
  const summary = tool?.summary ? c.gray(`(${tool.summary})`) : ''
  const head = `${accent(SYM.tool)} ${c.bold(name)}${summary ? ` ${summary}` : ''}`
  if (!verbose || !tool?.body) return head
  return `${head}\n${c.gray(indentBlock(clip(tool.body, 20), `${GUTTER}│ `))}`
}

export function renderToolResult(output: string, isError: boolean, verbose: boolean): string {
  const lines = verbose ? 20 : 4
  const body = indentBlock(clip(output, lines), `${GUTTER}⎿ `)
  return isError ? c.red(body) : c.gray(body)
}

function clip(text: string, maxLines: number): string {
  const lines = text.split('\n')
  if (lines.length <= maxLines) return text
  return `${lines.slice(0, maxLines).join('\n')}\n… +${lines.length - maxLines} lines`
}

export function renderMessage(message: ChatMessage, verbose: boolean): string | null {
  if (message.role === 'assistant') return message.text ? renderAssistant(message.text) : null
  if (message.role === 'user') return message.text ? renderUser(message.text) : null
  if (message.role === 'tool') return renderToolCall(message, verbose)
  return renderSystem(message)
}

/** The one-line footer after each turn — model, mode, tokens, limit countdown. */
export function renderStatusLine(state: SessionRuntimeState, cwd: string): string {
  const bits: string[] = [
    accent(modelPillLabel(state.model)),
    c.gray(state.permissionMode),
    c.gray(shortCwd(cwd))
  ]
  if (state.fastMode) bits.push(c.yellow('fast'))
  if (state.autoResume) bits.push(c.cyan('auto-resume'))
  if (state.tokensLabel) bits.push(c.gray(state.tokensLabel))
  if (state.durationLabel) bits.push(c.gray(state.durationLabel))
  if (state.status === 'paused_limit' && state.resumeAt) {
    bits.push(c.yellow(`paused → ${formatCountdown(state.resumeAt)}`))
  }
  return c.gray(bits.join(c.gray(` ${SYM.bullet} `)))
}

export function formatCountdown(iso: string): string {
  const ms = Date.parse(iso) - Date.now()
  if (!Number.isFinite(ms)) return 'unknown'
  if (ms <= 0) return 'now'
  const mins = Math.round(ms / 60_000)
  if (mins < 60) return `${mins}m`
  return `${Math.floor(mins / 60)}h ${mins % 60}m`
}

export function shortCwd(cwd: string): string {
  const home = process.env.HOME || process.env.USERPROFILE || ''
  if (home && cwd.toLowerCase().startsWith(home.toLowerCase())) {
    return `~${cwd.slice(home.length).replace(/\\/g, '/')}`
  }
  return cwd.replace(/\\/g, '/')
}

function bar(pct: number, width = 20): string {
  const filled = Math.round((Math.max(0, Math.min(100, pct)) / 100) * width)
  const paint = pct >= 90 ? c.red : pct >= 70 ? c.yellow : c.green
  return paint('█'.repeat(filled)) + c.gray('░'.repeat(width - filled))
}

function renderUsageWindow(label: string, win: ClaudeUsageWindow | null): string {
  if (!win) return `${GUTTER}${label.padEnd(14)} ${c.gray('—')}`
  const reset = win.resetsAt ? c.gray(` resets in ${formatCountdown(win.resetsAt)}`) : ''
  return `${GUTTER}${label.padEnd(14)} ${bar(win.utilization)} ${String(Math.round(win.utilization)).padStart(3)}%${reset}`
}

export function renderUsage(snap: ClaudeUsageSnapshot): string {
  if (!snap.available) {
    const why =
      snap.reason === 'not_logged_in'
        ? 'not signed in to Claude Code — run /login'
        : snap.reason === 'unauthorized'
          ? 'the Claude Code login was rejected — run /login'
          : 'could not reach the usage API'
    return c.yellow(`${SYM.warn} Plan usage unavailable: ${why}`)
  }
  const lines = [
    c.bold(`Plan usage${snap.subscriptionType ? ` (${snap.subscriptionType})` : ''}${snap.stale ? c.gray(' · stale') : ''}`),
    renderUsageWindow('5-hour', snap.fiveHour),
    renderUsageWindow('Weekly', snap.sevenDay),
    renderUsageWindow('Weekly Sonnet', snap.sevenDaySonnet)
  ]
  return lines.join('\n')
}

export function renderSessionRow(session: ClaudeSessionInfo, index: number): string {
  const when = session.lastActivity ? relativeTime(session.lastActivity) : 'unknown'
  const branch = session.gitBranch ? c.gray(` ${SYM.bullet} ${session.gitBranch}`) : ''
  const live = session.activePid ? c.green(' ● live') : ''
  return `${c.gray(String(index + 1).padStart(2))}. ${c.bold(truncate(session.title, 52))}${live}\n${GUTTER}    ${c.gray(`${when} ${SYM.bullet} ${shortCwd(session.cwd)}`)}${branch}`
}

export function renderResumeSettings(settings: ResumeSettings): string {
  const flag = (on: boolean): string => (on ? c.green('on') : c.gray('off'))
  return [
    c.bold('Cost-control settings') + c.gray('  (shared with the desktop app)'),
    `${GUTTER}auto-compact       ${flag(settings.autoCompact)}   ${c.gray('/compact before the limit lands')}`,
    `${GUTTER}handoff-resume     ${flag(settings.handoffResume)}   ${c.gray('resume into a fresh session from a handoff note')}`,
    `${GUTTER}skip-when-complete ${flag(settings.skipWhenComplete)}   ${c.gray('do not resume work that already finished')}`,
    `${GUTTER}threshold          ${c.bold(`${settings.prepareThreshold}%`)} ${c.gray('of the 5-hour window before preparing')}`
  ].join('\n')
}

export function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

export function relativeTime(iso: string): string {
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms)) return 'unknown'
  const mins = Math.round(ms / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}
