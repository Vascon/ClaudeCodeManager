import { existsSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

/**
 * Known install locations, checked before falling back to PATH.
 *
 * PATH alone is not enough: an app launched from Finder, a .desktop entry or the
 * Windows shell inherits the desktop session's environment, which usually lacks
 * the shell rc files that put `claude` on PATH in a terminal.
 */
function candidatePaths(): string[] {
  const home = homedir()
  const list: (string | undefined)[] = [process.env.CLAUDE_CODE_PATH]

  if (process.platform === 'win32') {
    list.push(
      join(
        process.env.LOCALAPPDATA ?? '',
        'Microsoft',
        'WinGet',
        'Packages',
        'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe',
        'claude.exe'
      ),
      join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Claude Code', 'claude.exe'),
      join(process.env.ProgramFiles ?? '', 'Claude Code', 'claude.exe'),
      join(process.env.APPDATA ?? '', 'npm', 'claude.cmd'),
      join(home, '.local', 'bin', 'claude.exe'),
      join(home, '.bun', 'bin', 'claude.exe')
    )
  } else {
    list.push(
      // Claude Code's own local installer
      join(home, '.claude', 'local', 'claude'),
      join(home, '.local', 'bin', 'claude'),
      join(home, 'bin', 'claude'),
      join(home, '.bun', 'bin', 'claude'),
      '/usr/local/bin/claude',
      '/usr/bin/claude',
      // Homebrew: Apple silicon, then Intel
      '/opt/homebrew/bin/claude',
      '/usr/local/opt/claude-code/bin/claude'
    )
  }

  return list.filter((p): p is string => Boolean(p && p.trim()))
}

/** Ask the OS where `claude` lives on PATH. */
async function lookupOnPath(): Promise<string | null> {
  const [cmd, args] =
    process.platform === 'win32' ? ['where.exe', ['claude']] : ['/usr/bin/which', ['claude']]
  try {
    const { stdout } = await execFileAsync(cmd as string, args as string[], {
      windowsHide: true,
      timeout: 5000
    })
    const first = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean)
    return first && existsSync(first) ? first : null
  } catch {
    return null
  }
}

let cached: string | null | undefined

export async function findClaudeExecutable(): Promise<string | null> {
  if (cached !== undefined) return cached

  for (const candidate of candidatePaths()) {
    if (existsSync(candidate)) {
      cached = candidate
      return cached
    }
  }

  cached = await lookupOnPath()
  return cached
}

let helpText: string | null | undefined

/**
 * Whether the installed CLI understands a flag. Older builds abort on unknown
 * options, so every optional flag has to be probed before it is passed.
 */
export async function claudeSupportsFlag(flag: string): Promise<boolean> {
  if (helpText === undefined) {
    const claude = await findClaudeExecutable()
    if (!claude) {
      helpText = null
      return false
    }
    try {
      const { stdout } = await execFileAsync(claude, ['--help'], {
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8'
      })
      helpText = stdout
    } catch {
      helpText = null
    }
  }
  return helpText ? helpText.includes(flag) : false
}

export async function runClaudeJson<T>(
  args: string[],
  options?: { cwd?: string; timeoutMs?: number }
): Promise<T> {
  const claude = await findClaudeExecutable()
  if (!claude) throw new Error('Claude Code CLI not found. Install Claude Code first.')

  const { stdout } = await execFileAsync(claude, args, {
    cwd: options?.cwd,
    windowsHide: true,
    timeout: options?.timeoutMs ?? 15000,
    maxBuffer: 10 * 1024 * 1024,
    encoding: 'utf8'
  })

  return JSON.parse(stdout) as T
}
