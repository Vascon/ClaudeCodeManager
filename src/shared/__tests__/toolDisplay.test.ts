import { describe, expect, it } from 'vitest'
import { clampToolOutput, formatToolCall, shortenPath, truncate } from '../toolDisplay'

const CWD = 'C:\\Projects\\travessa'

describe('shortenPath', () => {
  it('makes a path relative to the session folder', () => {
    expect(shortenPath('C:\\Projects\\travessa\\src\\api\\user.ts', CWD)).toBe('src/api/user.ts')
  })

  it('keeps only the tail when outside the session folder', () => {
    expect(shortenPath('C:\\Other\\deep\\nested\\tree\\file.ts')).toBe('…/nested/tree/file.ts')
    expect(shortenPath('C:\\a\\b.ts')).toBe('C:/a/b.ts')
  })

  it('is case-insensitive about the drive and separators', () => {
    expect(shortenPath('c:/projects/travessa/src/x.ts', CWD)).toBe('src/x.ts')
  })
})

describe('truncate', () => {
  it('collapses whitespace and caps length', () => {
    expect(truncate('git   add\n  README.md')).toBe('git add README.md')
    expect(truncate('a'.repeat(200))).toHaveLength(120)
    expect(truncate('a'.repeat(200)).endsWith('…')).toBe(true)
  })
})

describe('formatToolCall', () => {
  it('surfaces the actual bash command instead of the tool name', () => {
    const d = formatToolCall('Bash', { command: 'git add README.md && git status --short' })
    expect(d.summary).toBe('git add README.md && git status --short')
    expect(d.format).toBe('bash')
  })

  it('prefers the human description when one is given', () => {
    const d = formatToolCall('Bash', {
      command: 'git add -A && git commit -m x',
      description: 'Stage remaining edits alongside kasm deletion'
    })
    expect(d.summary).toBe('Stage remaining edits alongside kasm deletion')
    expect(d.body).toContain('# Stage remaining edits alongside kasm deletion')
    expect(d.body).toContain('git commit')
  })

  it('renders an edit as a diff', () => {
    const d = formatToolCall(
      'Edit',
      {
        file_path: 'C:\\Projects\\travessa\\src\\app.ts',
        old_string: 'const a = 1',
        new_string: 'const a = 2'
      },
      CWD
    )
    expect(d.summary).toBe('src/app.ts')
    expect(d.format).toBe('diff')
    expect(d.body).toBe('- const a = 1\n+ const a = 2')
  })

  it('shows the read range when the file is partially read', () => {
    const d = formatToolCall(
      'Read',
      { file_path: 'C:\\Projects\\travessa\\src/app.ts', offset: 40, limit: 20 },
      CWD
    )
    expect(d.summary).toBe('src/app.ts (from line 40, 20 lines)')
  })

  it('summarises a todo list by progress', () => {
    const d = formatToolCall('TodoWrite', {
      todos: [
        { content: 'one', status: 'completed' },
        { content: 'two', status: 'in_progress' }
      ]
    })
    expect(d.summary).toBe('1/2 done')
    expect(d.body).toBe('[x] one\n[~] two')
  })

  it('falls back to readable JSON for unknown tools', () => {
    const d = formatToolCall('SomeMcpTool', { alpha: 1 })
    expect(d.format).toBe('json')
    expect(d.body).toContain('"alpha": 1')
  })

  it('never throws on missing or malformed input', () => {
    expect(() => formatToolCall('Bash', null)).not.toThrow()
    expect(() => formatToolCall('Edit', {})).not.toThrow()
    expect(formatToolCall('Bash', {}).summary).toBe('')
  })
})

describe('clampToolOutput', () => {
  it('caps long output by lines and reports the remainder', () => {
    const out = clampToolOutput(Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n'), 10)
    expect(out.split('\n')).toHaveLength(11)
    expect(out).toContain('90 more lines')
  })

  it('leaves short output untouched', () => {
    expect(clampToolOutput('ok')).toBe('ok')
  })
})
