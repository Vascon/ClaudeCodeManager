/**
 * Turns a raw tool_use input into something worth reading: a one-line summary for
 * the collapsed row, and a formatted body for when it is expanded.
 */

export type ToolBodyFormat = 'bash' | 'diff' | 'text' | 'json'

export interface ToolCallDisplay {
  /** Short label for the collapsed row, e.g. "git add README.md". */
  summary: string
  /** Full detail shown once expanded. */
  body: string
  format: ToolBodyFormat
}

const SUMMARY_MAX = 120

export function truncate(text: string, max = SUMMARY_MAX): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine
}

/** Keep the tail of a path — enough to identify the file without the noise. */
export function shortenPath(raw: string, cwd?: string | null): string {
  const path = raw.trim()
  if (!path) return ''
  if (cwd) {
    const norm = (s: string): string => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const nPath = path.replace(/\\/g, '/')
    const nCwd = norm(cwd)
    if (norm(nPath).startsWith(nCwd + '/')) return nPath.slice(nCwd.length + 1)
  }
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts.length <= 3 ? parts.join('/') : `…/${parts.slice(-3).join('/')}`
}

function str(input: Record<string, unknown>, key: string): string | null {
  const v = input[key]
  return typeof v === 'string' && v.trim() ? v : null
}

/** Minimal old→new diff for Edit-style tools. */
function buildDiff(oldText: string, newText: string): string {
  const out: string[] = []
  for (const line of oldText.split('\n')) out.push(`- ${line}`)
  for (const line of newText.split('\n')) out.push(`+ ${line}`)
  return out.join('\n')
}

export function formatToolCall(
  toolName: string,
  input: Record<string, unknown> | null | undefined,
  cwd?: string | null
): ToolCallDisplay {
  const raw = input ?? {}
  const name = toolName || 'Tool'

  if (name === 'Bash' || name === 'BashOutput') {
    const command = str(raw, 'command') ?? ''
    const description = str(raw, 'description')
    if (command) {
      return {
        summary: truncate(description || command),
        body: description ? `# ${description}\n${command}` : command,
        format: 'bash'
      }
    }
  }

  if (name === 'Edit' || name === 'NotebookEdit') {
    const file = str(raw, 'file_path') ?? str(raw, 'notebook_path') ?? ''
    const oldText = str(raw, 'old_string')
    const newText = str(raw, 'new_string')
    if (file && oldText != null && newText != null) {
      return {
        summary: shortenPath(file, cwd),
        body: buildDiff(oldText, newText),
        format: 'diff'
      }
    }
    if (file) return { summary: shortenPath(file, cwd), body: file, format: 'text' }
  }

  if (name === 'Write') {
    const file = str(raw, 'file_path')
    const content = str(raw, 'content')
    if (file) {
      return {
        summary: shortenPath(file, cwd),
        body: content ?? file,
        format: 'text'
      }
    }
  }

  if (name === 'Read') {
    const file = str(raw, 'file_path')
    if (file) {
      const offset = raw.offset
      const limit = raw.limit
      const range =
        typeof offset === 'number' || typeof limit === 'number'
          ? ` (from line ${typeof offset === 'number' ? offset : 1}${
              typeof limit === 'number' ? `, ${limit} lines` : ''
            })`
          : ''
      return { summary: `${shortenPath(file, cwd)}${range}`, body: file, format: 'text' }
    }
  }

  if (name === 'Grep' || name === 'Glob') {
    const pattern = str(raw, 'pattern')
    if (pattern) {
      const where = str(raw, 'path') ?? str(raw, 'glob')
      return {
        summary: truncate(where ? `${pattern} — in ${shortenPath(where, cwd)}` : pattern),
        body: JSON.stringify(raw, null, 2),
        format: 'json'
      }
    }
  }

  if (name === 'WebFetch' || name === 'WebSearch') {
    const target = str(raw, 'url') ?? str(raw, 'query')
    if (target) return { summary: truncate(target), body: target, format: 'text' }
  }

  if (name === 'Task' || name === 'Agent') {
    const description = str(raw, 'description') ?? str(raw, 'subagent_type')
    const prompt = str(raw, 'prompt')
    if (description) {
      return { summary: truncate(description), body: prompt ?? description, format: 'text' }
    }
  }

  if (name === 'TodoWrite' && Array.isArray(raw.todos)) {
    const todos = raw.todos as { content?: unknown; status?: unknown }[]
    const done = todos.filter((t) => t.status === 'completed').length
    return {
      summary: `${done}/${todos.length} done`,
      body: todos
        .map((t) => {
          const mark = t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[~]' : '[ ]'
          return `${mark} ${String(t.content ?? '')}`
        })
        .join('\n'),
      format: 'text'
    }
  }

  // Unknown tool: show whatever scalar reads best, keep the full input available.
  const firstScalar =
    str(raw, 'description') ?? str(raw, 'query') ?? str(raw, 'path') ?? str(raw, 'file_path')
  let body: string
  try {
    body = JSON.stringify(raw, null, 2)
  } catch {
    body = String(raw)
  }
  return {
    summary: firstScalar ? truncate(firstScalar) : '',
    body: body === '{}' ? '' : body,
    format: 'json'
  }
}

/** Trim tool output to something a chat row can hold. */
export function clampToolOutput(text: string, maxLines = 40, maxChars = 4000): string {
  let out = text.length > maxChars ? `${text.slice(0, maxChars)}\n…` : text
  const lines = out.split('\n')
  if (lines.length > maxLines) {
    out = `${lines.slice(0, maxLines).join('\n')}\n… ${lines.length - maxLines} more lines`
  }
  return out
}
