import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { activeLineEditor, readLine } from '../lineEditor'
import { select } from '../prompt'

class FakeStdin extends EventEmitter {
  isTTY = true
  paused = false
  rawMode = false

  setRawMode(value: boolean): this {
    this.rawMode = value
    return this
  }

  resume(): this {
    this.paused = false
    return this
  }

  pause(): this {
    this.paused = true
    return this
  }

  press(...keys: string[]): void {
    for (const key of keys) this.emit('data', Buffer.from(key, 'utf8'))
  }
}

const ESC = '\u001b'
const UP = `${ESC}[A`
const DOWN = `${ESC}[B`
const LEFT = `${ESC}[D`
const RIGHT = `${ESC}[C`
const HOME = '\u0001'
const ENTER = '\r'
const BACKSPACE = '\u007f'
const CTRL_C = '\u0003'
const CTRL_D = '\u0004'
const CTRL_U = '\u0015'

let stdin: FakeStdin
let originalStdin: NodeJS.ReadStream
let originalWrite: typeof process.stdout.write

beforeEach(() => {
  stdin = new FakeStdin()
  originalStdin = process.stdin
  Object.defineProperty(process, 'stdin', { value: stdin, configurable: true })
  originalWrite = process.stdout.write
  process.stdout.write = (() => true) as typeof process.stdout.write
})

afterEach(() => {
  Object.defineProperty(process, 'stdin', { value: originalStdin, configurable: true })
  process.stdout.write = originalWrite
})

const open = (over: Partial<Parameters<typeof readLine>[0]> = {}) =>
  readLine({ prompt: '> ', history: [], ...over })

describe('readLine', () => {
  it('returns what was typed', async () => {
    const pending = open()
    stdin.press('h', 'i', ENTER)
    await expect(pending).resolves.toEqual({ kind: 'line', text: 'hi' })
  })

  it('handles a whole pasted chunk at once', async () => {
    const pending = open()
    stdin.press('fix the flaky test\r')
    await expect(pending).resolves.toEqual({ kind: 'line', text: 'fix the flaky test' })
  })

  it('edits with backspace and the arrow keys', async () => {
    const pending = open()
    stdin.press('a', 'b', 'c', LEFT, 'X', ENTER)
    await expect(pending).resolves.toEqual({ kind: 'line', text: 'abXc' })

    const second = open()
    stdin.press('a', 'b', 'c', BACKSPACE, ENTER)
    await expect(second).resolves.toEqual({ kind: 'line', text: 'ab' })

    const third = open()
    stdin.press('a', 'b', HOME, 'Z', RIGHT, RIGHT, '!', ENTER)
    await expect(third).resolves.toEqual({ kind: 'line', text: 'Zab!' })
  })

  it('clears the line with Ctrl+U', async () => {
    const pending = open()
    stdin.press('n', 'o', 'p', 'e', CTRL_U, 'y', ENTER)
    await expect(pending).resolves.toEqual({ kind: 'line', text: 'y' })
  })

  it('walks history with up/down and keeps the draft', async () => {
    const pending = open({ history: ['first', 'second'] })
    stdin.press('dra')
    stdin.press(UP)
    stdin.press(UP)
    stdin.press(DOWN)
    stdin.press(DOWN)
    stdin.press(ENTER)
    await expect(pending).resolves.toEqual({ kind: 'line', text: 'dra' })

    const recall = open({ history: ['first', 'second'] })
    stdin.press(UP, ENTER)
    await expect(recall).resolves.toEqual({ kind: 'line', text: 'second' })
  })

  it('reports Ctrl+C and Ctrl+D separately', async () => {
    const interrupted = open()
    stdin.press(CTRL_C)
    await expect(interrupted).resolves.toEqual({ kind: 'interrupt' })

    const eof = open()
    stdin.press(CTRL_D)
    await expect(eof).resolves.toEqual({ kind: 'eof' })

    // Ctrl+D with text in the buffer is not an EOF.
    const notEof = open()
    stdin.press('x', CTRL_D, ENTER)
    await expect(notEof).resolves.toEqual({ kind: 'line', text: 'x' })
  })

  it('opens the palette when `/` starts an empty line, but not mid-word', async () => {
    const palette = open({ paletteOnSlash: true })
    stdin.press('/')
    await expect(palette).resolves.toEqual({ kind: 'palette' })

    const path = open({ paletteOnSlash: true })
    stdin.press('c', 'd', ' ', '/', 't', 'm', 'p', ENTER)
    await expect(path).resolves.toEqual({ kind: 'line', text: 'cd /tmp' })
  })

  it('accepts a prefill from the palette and lets arguments follow', async () => {
    const pending = open({ prefill: '/model ' })
    stdin.press('h', 'a', 'i', 'k', 'u', ENTER)
    await expect(pending).resolves.toEqual({ kind: 'line', text: '/model haiku' })
  })

  it('releases stdin and clears the active editor when it resolves', async () => {
    const pending = open()
    expect(activeLineEditor()).not.toBeNull()
    stdin.press(ENTER)
    await pending

    expect(activeLineEditor()).toBeNull()
    expect(stdin.rawMode).toBe(false)
    expect(stdin.paused).toBe(false)
    expect(stdin.listenerCount('data')).toBe(0)
  })
})

/**
 * The bug this whole layer exists for: readline could not be detached from
 * stdin, so after one picker the prompt and the picker both consumed keys and
 * the `/` palette never opened again.
 */
describe('editor and picker never read stdin at the same time', () => {
  it('leaves exactly one reader attached at every step', async () => {
    for (let round = 0; round < 3; round++) {
      const line = readLine({ prompt: '> ', history: [], paletteOnSlash: true })
      expect(stdin.listenerCount('data')).toBe(1)
      stdin.press('/')
      expect(await line).toEqual({ kind: 'palette' })
      expect(stdin.listenerCount('data')).toBe(0)

      const picker = select({
        title: 'Commands',
        options: [{ label: '/model' }, { label: '/usage' }],
        filterable: true,
        initialQuery: '/',
        closeOnEmptyQuery: true
      })
      expect(stdin.listenerCount('data')).toBe(1)
      stdin.press('u')
      stdin.press(ENTER)
      expect(await picker).toEqual({ indices: [1], cancelled: false })
      expect(stdin.listenerCount('data')).toBe(0)

      const followUp = readLine({ prompt: '> ', history: [], prefill: '/usage' })
      expect(stdin.listenerCount('data')).toBe(1)
      stdin.press(ENTER)
      expect(await followUp).toEqual({ kind: 'line', text: '/usage' })
      expect(stdin.listenerCount('data')).toBe(0)
    }
  })
})
