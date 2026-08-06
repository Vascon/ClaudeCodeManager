/**
 * The prompt line, written by hand instead of with `readline`.
 *
 * Node's readline cannot be detached from stdin: `Interface.pause()` only pauses
 * the shared stream, so the moment a raw-mode picker calls `stdin.resume()` the
 * interface starts consuming the same keystrokes again — the picker and the
 * prompt fight over every arrow key, and the Enter that closes a picker also
 * submits a line. Owning the reader outright means exactly one consumer of stdin
 * at any time, which is what makes the `/` palette work on every invocation
 * rather than only the first.
 */

import { accent, termWidth } from './ui'

export type LineOutcome =
  | { kind: 'line'; text: string }
  /** `/` was typed on an empty line — the caller opens the command palette. */
  | { kind: 'palette' }
  /** stdin closed (Ctrl+D on an empty line). */
  | { kind: 'eof' }
  | { kind: 'interrupt' }

export interface ActiveLineEditor {
  /** Erase the prompt line so streamed output can take its place. */
  erase(): void
  /** Draw the prompt and the text typed so far again. */
  redraw(): void
}

let active: ActiveLineEditor | null = null

/** The editor currently on screen, if any — used to keep output from colliding. */
export function activeLineEditor(): ActiveLineEditor | null {
  return active
}

const CSI_FINAL = /[A-Za-z~]/

/**
 * Split one raw chunk into keys. A chunk can hold a whole escape sequence, a
 * pasted paragraph, or both, so keys are consumed one at a time.
 */
function nextKey(data: string, index: number): { key: string; next: number } {
  const ch = data[index]!
  if (ch !== '\u001b') return { key: ch, next: index + 1 }

  const second = data[index + 1]
  if (second === '[' || second === 'O') {
    let i = index + 2
    while (i < data.length && !CSI_FINAL.test(data[i]!)) i++
    if (i < data.length) return { key: data.slice(index, i + 1), next: i + 1 }
  }
  return { key: '\u001b', next: index + 1 }
}

function visibleLength(text: string): number {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').length
}

export interface ReadLineOptions {
  prompt: string
  /** Text already in the buffer, e.g. a command the palette just inserted. */
  prefill?: string
  history: string[]
  /** Typing `/` on an empty line resolves with `palette` instead of inserting. */
  paletteOnSlash?: boolean
}

export function readLine(opts: ReadLineOptions): Promise<LineOutcome> {
  const { prompt, history } = opts

  return new Promise<LineOutcome>((resolve) => {
    let buffer = opts.prefill ?? ''
    let cursor = buffer.length
    /** First visible character, so long input scrolls instead of wrapping. */
    let view = 0
    let historyIndex = history.length
    let draft = ''
    let visible = false

    const render = (): void => {
      const promptWidth = visibleLength(prompt)
      const avail = Math.max(10, termWidth() - promptWidth - 1)
      if (cursor < view) view = cursor
      if (cursor - view > avail) view = cursor - avail
      const slice = buffer.slice(view, view + avail)
      process.stdout.write(
        `\u001b[2K\r${prompt}${slice}\u001b[${promptWidth + (cursor - view) + 1}G`
      )
      visible = true
    }

    const erase = (): void => {
      if (!visible) return
      process.stdout.write('\u001b[2K\r')
      visible = false
    }

    const finish = (outcome: LineOutcome, echo: boolean): void => {
      process.stdin.off('data', onData)
      if (process.stdin.isTTY) process.stdin.setRawMode(false)
      active = null
      erase()
      // Keep what was typed in the scrollback, the way a shell does.
      if (echo) process.stdout.write(`${prompt}${buffer}\n`)
      resolve(outcome)
    }

    const insert = (text: string): void => {
      buffer = buffer.slice(0, cursor) + text + buffer.slice(cursor)
      cursor += text.length
    }

    const recallHistory = (delta: number): void => {
      if (history.length === 0) return
      if (historyIndex === history.length) draft = buffer
      const next = Math.min(history.length, Math.max(0, historyIndex + delta))
      if (next === historyIndex) return
      historyIndex = next
      buffer = next === history.length ? draft : history[next]!
      cursor = buffer.length
      view = 0
    }

    const onData = (chunk: Buffer | string): void => {
      const data = chunk.toString()
      let i = 0
      let dirty = false

      while (i < data.length) {
        const { key, next } = nextKey(data, i)
        i = next

        switch (key) {
          case '\r':
          case '\n':
            finish({ kind: 'line', text: buffer }, true)
            return
          case '\u0003': // Ctrl+C
            finish({ kind: 'interrupt' }, false)
            return
          case '\u0004': // Ctrl+D
            if (buffer.length === 0) {
              finish({ kind: 'eof' }, false)
              return
            }
            break
          case '\u007f':
          case '\b':
            if (cursor > 0) {
              buffer = buffer.slice(0, cursor - 1) + buffer.slice(cursor)
              cursor--
              dirty = true
            }
            break
          case '\u001b[3~': // Delete
            if (cursor < buffer.length) {
              buffer = buffer.slice(0, cursor) + buffer.slice(cursor + 1)
              dirty = true
            }
            break
          case '\u001b[D':
            if (cursor > 0) {
              cursor--
              dirty = true
            }
            break
          case '\u001b[C':
            if (cursor < buffer.length) {
              cursor++
              dirty = true
            }
            break
          case '\u001b[A':
            recallHistory(-1)
            dirty = true
            break
          case '\u001b[B':
            recallHistory(1)
            dirty = true
            break
          case '\u0001': // Ctrl+A
          case '\u001b[H':
          case '\u001b[1~':
            cursor = 0
            dirty = true
            break
          case '\u0005': // Ctrl+E
          case '\u001b[F':
          case '\u001b[4~':
            cursor = buffer.length
            dirty = true
            break
          case '\u0015': // Ctrl+U
            buffer = buffer.slice(cursor)
            cursor = 0
            view = 0
            dirty = true
            break
          case '\u000b': // Ctrl+K
            buffer = buffer.slice(0, cursor)
            dirty = true
            break
          case '\t':
            // Reserved for the palette; a literal tab in a prompt helps nobody.
            break
          default: {
            if (key === '\u001b' || key.startsWith('\u001b')) break
            if (key < ' ') break
            if (opts.paletteOnSlash && key === '/' && buffer.length === 0) {
              finish({ kind: 'palette' }, false)
              return
            }
            insert(key)
            dirty = true
          }
        }
      }

      if (dirty) render()
    }

    active = { erase, redraw: render }
    process.stdin.resume()
    if (process.stdin.isTTY) process.stdin.setRawMode(true)
    process.stdin.on('data', onData)
    render()
  })
}

/** The `❯ ` shown at the start of the input line. */
export function promptText(): string {
  return `${accent('❯')} `
}
