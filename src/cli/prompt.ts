/**
 * Raw-mode interactive pickers: the terminal equivalents of the GUI's
 * AskUserQuestion cards, permission dialogs, model menu and slash-command palette.
 *
 * A picker owns stdin outright while it is open. `stream.pause()` stops the whole
 * stream rather than one listener, so a second reader would see the same keys —
 * the prompt's line editor is always closed before a picker opens.
 */

import { SYM, accent, c } from './ui'

const KEY = {
  ctrlC: '\u0003',
  ctrlD: '\u0004',
  enter: '\r',
  newline: '\n',
  tab: '\t',
  backspace: '\u007f',
  backspaceAlt: '\b',
  esc: '\u001b',
  up: '\u001b[A',
  down: '\u001b[B',
  space: ' '
}

/** How many rows of the list to show at once. */
const WINDOW = 8

export interface SelectOption {
  label: string
  /** Second line under the label. */
  description?: string
  /** Right-aligned hint, e.g. a keyboard shortcut or source. */
  hint?: string
}

export interface SelectResult {
  /** Indices into the *original* options array, in display order. */
  indices: number[]
  cancelled: boolean
}

export interface SelectOptions {
  title: string
  subtitle?: string | null
  options: SelectOption[]
  multi?: boolean
  initial?: number[]
  /** Let the user narrow the list by typing, like Claude Code's `/` menu. */
  filterable?: boolean
  /** Starting query text — for the command palette this is the `/` already typed. */
  initialQuery?: string
  /** Backspacing past the last character cancels instead of showing everything. */
  closeOnEmptyQuery?: boolean
}

function matches(option: SelectOption, query: string): boolean {
  if (!query) return true
  const q = query.toLowerCase()
  if (option.label.toLowerCase().startsWith(q)) return true
  if (option.label.toLowerCase().includes(q)) return true
  return Boolean(option.description?.toLowerCase().includes(q.replace(/^\//, '')))
}

/**
 * Show a list and resolve with what the user picked.
 * Resolves `cancelled` on Esc / Ctrl+C so callers can fall back to a deny.
 */
export function select(opts: SelectOptions): Promise<SelectResult> {
  const { title, options, multi = false, filterable = false } = opts
  const subtitle = opts.subtitle ?? null

  if (options.length === 0) return Promise.resolve({ indices: [], cancelled: true })

  // No TTY (piped input, CI): take the first option rather than hanging forever.
  if (!process.stdin.isTTY) {
    return Promise.resolve({ indices: opts.initial?.length ? opts.initial : [0], cancelled: false })
  }

  return new Promise<SelectResult>((resolve) => {
    let query = opts.initialQuery ?? ''
    /** Indices into `options` that survive the current query. */
    let shown: number[] = options.map((_, i) => i)
    let cursor = 0
    const chosen = new Set<number>(multi ? (opts.initial ?? []) : [])
    let painted = 0

    const refilter = (): void => {
      shown = options.map((_, i) => i).filter((i) => matches(options[i]!, query))
      cursor = 0
    }

    if (filterable && query) refilter()
    else if (opts.initial?.[0] !== undefined) cursor = shown.indexOf(opts.initial[0]!)
    if (cursor < 0) cursor = 0

    const paint = (): void => {
      if (painted > 0) process.stdout.write(`\u001b[${painted}A\u001b[0J`)

      const lines: string[] = ['', c.bold(title)]
      if (filterable) lines.push(`${accent(SYM.arrow)} ${query}${c.gray('▌')}`)
      if (subtitle) lines.push(c.gray(subtitle))

      if (shown.length === 0) {
        lines.push(c.gray('  no matches'))
      } else {
        // Keep the cursor inside a fixed-height window so long lists do not
        // repaint the whole screen on every keystroke.
        const start = Math.max(0, Math.min(cursor - Math.floor(WINDOW / 2), shown.length - WINDOW))
        const slice = shown.slice(Math.max(0, start), Math.max(0, start) + WINDOW)
        slice.forEach((optionIndex, row) => {
          const i = Math.max(0, start) + row
          const opt = options[optionIndex]!
          const active = i === cursor
          const marker = multi
            ? chosen.has(optionIndex)
              ? c.green('[x]')
              : c.gray('[ ]')
            : active
              ? accent(SYM.arrow)
              : ' '
          const label = active ? c.bold(opt.label) : opt.label
          const hint = opt.hint ? c.gray(`  ${opt.hint}`) : ''
          lines.push(` ${marker} ${label}${hint}`)
          if (opt.description) lines.push(`     ${c.gray(truncateTo(opt.description, 88))}`)
        })
        if (shown.length > WINDOW) {
          lines.push(c.gray(`  ${cursor + 1}/${shown.length}`))
        }
      }

      lines.push(
        c.gray(
          filterable
            ? '  type to filter · ↑/↓ move · enter select · esc cancel'
            : multi
              ? '  ↑/↓ move · space toggle · enter confirm · esc cancel'
              : '  ↑/↓ move · enter select · esc cancel'
        )
      )

      const body = lines.join('\n')
      process.stdout.write(`${body}\n`)
      painted = body.split('\n').length
    }

    const finish = (result: SelectResult): void => {
      process.stdin.off('data', onData)
      if (process.stdin.isTTY) process.stdin.setRawMode(false)
      // Deliberately not pausing stdin: the caller's readline owns it again, and
      // pausing here would leave the process with nothing keeping it alive.
      if (painted > 0) process.stdout.write(`\u001b[${painted}A\u001b[0J`)
      const summary = result.cancelled
        ? c.gray(`${SYM.cross} cancelled`)
        : `${c.green(SYM.check)} ${result.indices.map((i) => options[i]?.label ?? '').join(', ')}`
      process.stdout.write(`${c.bold(title)}\n  ${summary}\n\n`)
      resolve(result)
    }

    const accept = (): void => {
      if (shown.length === 0) {
        finish({ indices: [], cancelled: true })
        return
      }
      if (multi) {
        const picked = [...chosen].sort((a, b) => a - b)
        finish({ indices: picked.length ? picked : [shown[cursor]!], cancelled: false })
        return
      }
      finish({ indices: [shown[cursor]!], cancelled: false })
    }

    const onData = (buf: Buffer | string): void => {
      const key = buf.toString()

      if (key === KEY.ctrlC || key === KEY.ctrlD || key === KEY.esc) {
        finish({ indices: [], cancelled: true })
        return
      }
      if (key === KEY.up || (!filterable && key === 'k')) {
        if (shown.length) cursor = (cursor - 1 + shown.length) % shown.length
        paint()
        return
      }
      if (key === KEY.down || (!filterable && key === 'j')) {
        if (shown.length) cursor = (cursor + 1) % shown.length
        paint()
        return
      }
      if (key === KEY.enter || key === KEY.newline || (filterable && key === KEY.tab)) {
        accept()
        return
      }
      if (multi && !filterable && key === KEY.space) {
        const target = shown[cursor]
        if (target !== undefined) {
          if (chosen.has(target)) chosen.delete(target)
          else chosen.add(target)
        }
        paint()
        return
      }

      if (filterable) {
        if (key === KEY.backspace || key === KEY.backspaceAlt) {
          if (!query && opts.closeOnEmptyQuery) {
            finish({ indices: [], cancelled: true })
            return
          }
          query = query.slice(0, -1)
          if (!query && opts.closeOnEmptyQuery) {
            finish({ indices: [], cancelled: true })
            return
          }
          refilter()
          paint()
          return
        }
        // Printable characters narrow the list; control sequences are ignored.
        if (key.length === 1 && key >= ' ' && key !== '\u007f') {
          query += key
          refilter()
          paint()
        }
        return
      }

      // Number shortcuts, like the GUI's model picker.
      const digit = Number(key)
      if (Number.isInteger(digit) && digit >= 1 && digit <= Math.min(9, shown.length)) {
        cursor = digit - 1
        if (multi) {
          const target = shown[cursor]!
          if (chosen.has(target)) chosen.delete(target)
          else chosen.add(target)
          paint()
        } else {
          accept()
        }
      }
    }

    process.stdin.resume()
    if (process.stdin.isTTY) process.stdin.setRawMode(true)
    process.stdin.on('data', onData)
    paint()
  })
}

function truncateTo(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** Yes/no gate for anything destructive (session deletion, shim install). */
export async function confirm(question: string, defaultYes = false): Promise<boolean> {
  const result = await select({
    title: question,
    options: [{ label: 'Yes' }, { label: 'No' }],
    initial: [defaultYes ? 0 : 1]
  })
  return !result.cancelled && result.indices[0] === 0
}
