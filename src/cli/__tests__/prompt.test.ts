import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { select } from '../prompt'

/**
 * A stand-in for a raw-mode TTY stdin.
 *
 * `paused` and the listener count are the interesting bits: `select` used to call
 * `process.stdin.pause()` on the way out, which left the caller with a stopped
 * input stream and no work on the event loop — the process exited right after a
 * picker closed instead of returning to the prompt.
 */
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

  press(key: string): void {
    this.emit('data', Buffer.from(key, 'utf8'))
  }
}

const ESC = '\u001b'
const UP = `${ESC}[A`
const DOWN = `${ESC}[B`
const ENTER = '\r'
const BACKSPACE = '\u007f'

let stdin: FakeStdin
let originalStdin: NodeJS.ReadStream
let writes: string[]
let originalWrite: typeof process.stdout.write

beforeEach(() => {
  stdin = new FakeStdin()
  originalStdin = process.stdin
  Object.defineProperty(process, 'stdin', { value: stdin, configurable: true })

  writes = []
  originalWrite = process.stdout.write
  process.stdout.write = ((chunk: string) => {
    writes.push(String(chunk))
    return true
  }) as typeof process.stdout.write
})

afterEach(() => {
  Object.defineProperty(process, 'stdin', { value: originalStdin, configurable: true })
  process.stdout.write = originalWrite
  vi.restoreAllMocks()
})

const OPTIONS = [{ label: 'Opus 5' }, { label: 'Sonnet 5' }, { label: 'Haiku 4.5' }]

describe('select', () => {
  it('picks the highlighted option on Enter', async () => {
    const pending = select({ title: 'Model', options: OPTIONS })
    stdin.press(DOWN)
    stdin.press(ENTER)
    await expect(pending).resolves.toEqual({ indices: [1], cancelled: false })
  })

  it('leaves stdin readable so the caller can go back to its prompt', async () => {
    const pending = select({ title: 'Model', options: OPTIONS })
    stdin.press(ENTER)
    await pending

    expect(stdin.paused).toBe(false)
    expect(stdin.rawMode).toBe(false)
    expect(stdin.listenerCount('data')).toBe(0)
  })

  it('restores cooked mode when cancelled too', async () => {
    const pending = select({ title: 'Model', options: OPTIONS })
    stdin.press(ESC)
    await expect(pending).resolves.toEqual({ indices: [], cancelled: true })
    expect(stdin.paused).toBe(false)
    expect(stdin.rawMode).toBe(false)
  })

  it('wraps around at both ends', async () => {
    const pending = select({ title: 'Model', options: OPTIONS })
    stdin.press(UP)
    stdin.press(ENTER)
    await expect(pending).resolves.toEqual({ indices: [2], cancelled: false })
  })

  it('starts on the initial selection', async () => {
    const pending = select({ title: 'Model', options: OPTIONS, initial: [2] })
    stdin.press(ENTER)
    await expect(pending).resolves.toEqual({ indices: [2], cancelled: false })
  })

  it('supports number shortcuts', async () => {
    const pending = select({ title: 'Model', options: OPTIONS })
    stdin.press('3')
    await expect(pending).resolves.toEqual({ indices: [2], cancelled: false })
  })

  it('toggles several answers in multi-select', async () => {
    const pending = select({ title: 'Pick', options: OPTIONS, multi: true })
    stdin.press(' ')
    stdin.press(DOWN)
    stdin.press(DOWN)
    stdin.press(' ')
    stdin.press(ENTER)
    await expect(pending).resolves.toEqual({ indices: [0, 2], cancelled: false })
  })
})

describe('select — filterable command palette', () => {
  const COMMANDS = [
    { label: '/model', description: 'Change model' },
    { label: '/mode', description: 'Change permission mode' },
    { label: '/settings', description: 'Cost control' },
    { label: '/usage', description: 'Plan usage limits' }
  ]

  const palette = () =>
    select({
      title: 'Commands',
      options: COMMANDS,
      filterable: true,
      initialQuery: '/',
      closeOnEmptyQuery: true
    })

  it('narrows the list as the user types and returns the original index', async () => {
    const pending = palette()
    for (const ch of 'set') stdin.press(ch)
    stdin.press(ENTER)
    await expect(pending).resolves.toEqual({ indices: [2], cancelled: false })
  })

  it('keeps the arrow keys working over the filtered list', async () => {
    const pending = palette()
    for (const ch of 'mod') stdin.press(ch)
    // "/mod" matches /model and /mode; take the second.
    stdin.press(DOWN)
    stdin.press(ENTER)
    await expect(pending).resolves.toEqual({ indices: [1], cancelled: false })
  })

  it('closes when the user backspaces past the leading slash', async () => {
    const pending = palette()
    stdin.press(BACKSPACE)
    await expect(pending).resolves.toEqual({ indices: [], cancelled: true })
  })

  it('does not treat digits as shortcuts while filtering', async () => {
    const withDigits = select({
      title: 'Commands',
      options: [{ label: '/model' }, { label: '/mode' }, { label: '/m4' }],
      filterable: true,
      initialQuery: '/m',
      closeOnEmptyQuery: true
    })
    stdin.press('4')
    stdin.press(ENTER)
    // "4" narrowed the query to "/m4" rather than jumping to the 4th row.
    await expect(withDigits).resolves.toEqual({ indices: [2], cancelled: false })
  })

  it('reports a cancel when nothing matches', async () => {
    const pending = palette()
    for (const ch of 'zzz') stdin.press(ch)
    stdin.press(ENTER)
    await expect(pending).resolves.toEqual({ indices: [], cancelled: true })
    expect(writes.join('')).toContain('no matches')
  })
})
