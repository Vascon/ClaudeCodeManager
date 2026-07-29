export interface SlashCommand {
  name: string
  description: string
  /** If true, insert trailing space so user can type args */
  hasArgs?: boolean
  /** local = handled by manager; cli = sent to Claude Code */
  source: 'local' | 'builtin' | 'skill'
}

/** Built-in + local commands shown when typing `/`. */
export const SLASH_COMMANDS: SlashCommand[] = [
  { name: '/help', description: 'Help for Claude Code Manager', source: 'local' },
  { name: '/status', description: 'Show session status in the manager', source: 'local' },
  { name: '/clear', description: 'Note about clearing (TUI-only)', source: 'local' },
  { name: '/init', description: 'Initialize project with CLAUDE.md', source: 'builtin' },
  { name: '/compact', description: 'Summarize conversation to free context', hasArgs: true, source: 'builtin' },
  { name: '/model', description: 'Switch model for this session', hasArgs: true, source: 'builtin' },
  { name: '/effort', description: 'Set effort level (low…max)', hasArgs: true, source: 'builtin' },
  { name: '/permissions', description: 'Manage tool permission rules', source: 'builtin' },
  { name: '/config', description: 'Set config key=value', hasArgs: true, source: 'builtin' },
  { name: '/context', description: 'Show context usage', hasArgs: true, source: 'builtin' },
  { name: '/cost', description: 'Show usage / cost', source: 'builtin' },
  { name: '/usage', description: 'Show usage limits', source: 'builtin' },
  { name: '/diff', description: 'Show uncommitted / turn diffs', source: 'builtin' },
  { name: '/doctor', description: 'Diagnose Claude Code setup', source: 'builtin' },
  { name: '/review', description: 'Review code changes', hasArgs: true, source: 'builtin' },
  { name: '/security-review', description: 'Security-focused review', source: 'builtin' },
  { name: '/simplify', description: 'Simplify recent changes', source: 'builtin' },
  { name: '/code-review', description: 'Review current diff', hasArgs: true, source: 'skill' },
  { name: '/rename', description: 'Rename this session', hasArgs: true, source: 'builtin' },
  { name: '/export', description: 'Export conversation', hasArgs: true, source: 'builtin' },
  { name: '/memory', description: 'Edit memory / CLAUDE.md', source: 'builtin' },
  { name: '/todos', description: 'Show or manage todos', source: 'builtin' },
  { name: '/vim', description: 'Toggle vim mode', source: 'builtin' },
  { name: '/theme', description: 'Change theme', hasArgs: true, source: 'builtin' },
  { name: '/voice', description: 'Voice input settings', source: 'builtin' },
  { name: '/chrome', description: 'Claude in Chrome settings', source: 'builtin' },
  { name: '/mcp', description: 'Manage MCP servers', hasArgs: true, source: 'builtin' },
  { name: '/plugin', description: 'Manage plugins', hasArgs: true, source: 'builtin' },
  { name: '/skills', description: 'List available skills', source: 'builtin' },
  { name: '/agents', description: 'Manage subagents', source: 'builtin' },
  { name: '/hooks', description: 'Manage hooks', source: 'builtin' },
  { name: '/plan', description: 'Enter plan mode', hasArgs: true, source: 'builtin' },
  { name: '/fast', description: 'Toggle fast mode on/off', hasArgs: true, source: 'builtin' },
  { name: '/add-dir', description: 'Add a working directory', hasArgs: true, source: 'builtin' },
  { name: '/branch', description: 'Branch the conversation', hasArgs: true, source: 'builtin' },
  { name: '/fork', description: 'Fork session to background', hasArgs: true, source: 'builtin' },
  { name: '/resume', description: 'Resume another session', hasArgs: true, source: 'builtin' },
  { name: '/btw', description: 'Side question (no history)', hasArgs: true, source: 'builtin' },
  { name: '/bug', description: 'Report a bug', hasArgs: true, source: 'builtin' },
  { name: '/feedback', description: 'Send product feedback', hasArgs: true, source: 'builtin' },
  { name: '/desktop', description: 'Continue in Desktop app', source: 'builtin' },
  { name: '/exit', description: 'Exit (CLI); no-op here', source: 'builtin' }
]

export function filterSlashCommands(
  query: string,
  extra: SlashCommand[] = []
): SlashCommand[] {
  const q = query.toLowerCase()
  const all = [...extra, ...SLASH_COMMANDS]
  const seen = new Set<string>()
  const out: SlashCommand[] = []
  for (const cmd of all) {
    const key = cmd.name.toLowerCase()
    if (seen.has(key)) continue
    if (!key.startsWith(q) && !cmd.description.toLowerCase().includes(q.replace(/^\//, ''))) {
      continue
    }
    seen.add(key)
    out.push(cmd)
  }
  return out.slice(0, 40)
}

/** Map transcript model id → manager select value */
export function normalizeModelId(raw: string | null | undefined): string | null {
  if (!raw) return null
  const lower = raw.toLowerCase()
  if (lower === 'opus' || lower === 'sonnet' || lower === 'haiku' || lower === 'fable') return lower
  if (lower.includes('opus')) return 'opus'
  if (lower.includes('sonnet')) return 'sonnet'
  if (lower.includes('haiku')) return 'haiku'
  if (lower.includes('fable')) return 'fable'
  return raw
}
