import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readTranscriptMessages } from '../transcriptReader'

let dir: string

function writeTranscript(lines: unknown[]): string {
  const path = join(dir, 'session.jsonl')
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n'), 'utf8')
  return path
}

const CWD = 'C:\\Projects\\travessa'

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ccm-transcript-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('readTranscriptMessages', () => {
  it('renders a tool call with its command and output, not a bare label', async () => {
    const path = writeTranscript([
      {
        type: 'assistant',
        uuid: 'a1',
        cwd: CWD,
        timestamp: '2026-08-05T10:00:00Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Staging the edits.' },
            {
              type: 'tool_use',
              id: 'toolu_1',
              name: 'Bash',
              input: { command: 'git add README.md', description: 'Stage the readme' }
            }
          ]
        }
      },
      {
        type: 'user',
        uuid: 'u1',
        timestamp: '2026-08-05T10:00:01Z',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'M README.md' }]
        }
      }
    ])

    const messages = await readTranscriptMessages(path)

    // Prose and the tool call are separate rows.
    expect(messages).toHaveLength(2)
    expect(messages[0]).toMatchObject({ role: 'assistant', text: 'Staging the edits.' })

    const tool = messages[1]!
    expect(tool.role).toBe('tool')
    expect(tool.tool?.name).toBe('Bash')
    expect(tool.tool?.summary).toBe('Stage the readme')
    expect(tool.tool?.body).toContain('git add README.md')
    expect(tool.tool?.output).toBe('M README.md')
    expect(tool.tool?.outputIsError).toBe(false)
    // The old rendering duplicated the label into the body.
    expect(tool.text).toBe('')
  })

  it('marks a failed tool result', async () => {
    const path = writeTranscript([
      {
        type: 'assistant',
        uuid: 'a1',
        cwd: CWD,
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'exit 1' } }]
        }
      },
      {
        type: 'user',
        uuid: 'u1',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'command failed' }
          ]
        }
      }
    ])

    const messages = await readTranscriptMessages(path)
    expect(messages[0]?.tool?.outputIsError).toBe(true)
    expect(messages[0]?.tool?.output).toBe('command failed')
  })

  it('keeps parallel tool calls as separate rows with their own results', async () => {
    const path = writeTranscript([
      {
        type: 'assistant',
        uuid: 'a1',
        cwd: CWD,
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: `${CWD}\\a.ts` } },
            { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: `${CWD}\\b.ts` } }
          ]
        }
      },
      {
        type: 'user',
        uuid: 'u1',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 't2', content: 'contents of b' },
            { type: 'tool_result', tool_use_id: 't1', content: 'contents of a' }
          ]
        }
      }
    ])

    const messages = await readTranscriptMessages(path)
    expect(messages).toHaveLength(2)
    expect(messages[0]?.tool?.summary).toBe('a.ts')
    expect(messages[0]?.tool?.output).toBe('contents of a')
    expect(messages[1]?.tool?.summary).toBe('b.ts')
    expect(messages[1]?.tool?.output).toBe('contents of b')
  })

  it('renders an edit as a diff', async () => {
    const path = writeTranscript([
      {
        type: 'assistant',
        uuid: 'a1',
        cwd: CWD,
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 't1',
              name: 'Edit',
              input: {
                file_path: `${CWD}\\src\\app.ts`,
                old_string: 'let x = 1',
                new_string: 'let x = 2'
              }
            }
          ]
        }
      }
    ])

    const messages = await readTranscriptMessages(path)
    expect(messages[0]?.tool?.format).toBe('diff')
    expect(messages[0]?.tool?.summary).toBe('src/app.ts')
    expect(messages[0]?.tool?.body).toBe('- let x = 1\n+ let x = 2')
  })

  it('hides the interactive AskUserQuestion card from the tool log', async () => {
    const path = writeTranscript([
      {
        type: 'assistant',
        uuid: 'a1',
        cwd: CWD,
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: [] } }]
        }
      }
    ])
    expect(await readTranscriptMessages(path)).toHaveLength(0)
  })

  it('returns nothing for a missing file', async () => {
    expect(await readTranscriptMessages(join(dir, 'nope.jsonl'))).toEqual([])
  })
})
