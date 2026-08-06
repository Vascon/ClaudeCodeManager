/** Terminal primitives: colour, width-aware wrapping, and the working spinner. */

const FORCE_COLOR = process.env.FORCE_COLOR
const NO_COLOR = process.env.NO_COLOR

export const colorEnabled = ((): boolean => {
  if (NO_COLOR) return false
  if (FORCE_COLOR && FORCE_COLOR !== '0') return true
  return Boolean(process.stdout.isTTY)
})()

function wrap(open: number, close: number) {
  return (text: string): string => (colorEnabled ? `\u001b[${open}m${text}\u001b[${close}m` : text)
}

export const c = {
  reset: '\u001b[0m',
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  italic: wrap(3, 23),
  underline: wrap(4, 24),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
  gray: wrap(90, 39)
}

/** Claude's signature terracotta. */
export function accent(text: string): string {
  if (!colorEnabled) return text
  return `\u001b[38;5;209m${text}\u001b[39m`
}

export const SYM = {
  user: '>',
  assistant: '⏺',
  tool: '⏺',
  system: '·',
  bullet: '•',
  arrow: '❯',
  check: '✔',
  cross: '✘',
  warn: '!'
}

export function termWidth(): number {
  return Math.max(40, Math.min(process.stdout.columns || 100, 120))
}

/** Wrap prose to the terminal, preserving explicit newlines and indenting. */
export function wrapText(text: string, indent = '', width = termWidth()): string {
  const limit = Math.max(20, width - indent.length)
  const out: string[] = []
  for (const rawLine of text.split('\n')) {
    if (!rawLine.trim()) {
      out.push(indent.trimEnd())
      continue
    }
    // Code blocks and tables read worse re-wrapped than slightly over-wide.
    if (/^\s{4,}|^\s*[|`]/.test(rawLine)) {
      out.push(indent + rawLine)
      continue
    }
    let line = ''
    for (const word of rawLine.split(/\s+/)) {
      if (!line) {
        line = word
      } else if (line.length + 1 + word.length <= limit) {
        line += ` ${word}`
      } else {
        out.push(indent + line)
        line = word
      }
    }
    out.push(indent + line)
  }
  return out.join('\n')
}

export function indentBlock(text: string, indent: string): string {
  return text
    .split('\n')
    .map((l) => indent + l)
    .join('\n')
}

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

/**
 * A single-line "working…" indicator that has to get out of the way whenever the
 * session prints something. Every write goes through {@link Spinner.withPaused}
 * so the frame is erased first and repainted after.
 */
export class Spinner {
  private timer: NodeJS.Timeout | null = null
  private frame = 0
  private label = ''
  private startedAt = 0
  private visible = false
  private readonly enabled = Boolean(process.stdout.isTTY) && colorEnabled

  start(label: string): void {
    this.label = label
    if (!this.enabled) return
    if (this.timer) return
    this.startedAt = Date.now()
    this.timer = setInterval(() => this.paint(), 90)
    this.timer.unref?.()
    this.paint()
  }

  setLabel(label: string): void {
    if (label === this.label) return
    this.label = label
    if (this.timer) this.paint()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.erase()
    this.label = ''
  }

  isRunning(): boolean {
    return this.timer !== null
  }

  /** Run `fn` with the spinner erased, then repaint it. */
  withPaused<T>(fn: () => T): T {
    const wasRunning = this.timer !== null
    this.erase()
    try {
      return fn()
    } finally {
      if (wasRunning) this.paint()
    }
  }

  private paint(): void {
    if (!this.enabled || !this.label) return
    this.erase()
    const frame = SPINNER_FRAMES[this.frame++ % SPINNER_FRAMES.length]
    const secs = Math.floor((Date.now() - this.startedAt) / 1000)
    const elapsed = secs > 0 ? c.gray(` (${secs}s · esc to stop)`) : ''
    process.stdout.write(`${accent(frame)} ${c.dim(this.label)}${elapsed}`)
    this.visible = true
  }

  private erase(): void {
    if (!this.visible) return
    process.stdout.write('\u001b[2K\r')
    this.visible = false
  }
}
