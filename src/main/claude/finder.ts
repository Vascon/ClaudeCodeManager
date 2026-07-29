import { existsSync } from 'fs'
import { join } from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

const CANDIDATES = [
  process.env.CLAUDE_CODE_PATH,
  join(
    process.env.LOCALAPPDATA ?? '',
    'Microsoft',
    'WinGet',
    'Packages',
    'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe',
    'claude.exe'
  ),
  join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Claude Code', 'claude.exe'),
  join(process.env.ProgramFiles ?? '', 'Claude Code', 'claude.exe')
].filter(Boolean) as string[]

let cached: string | null | undefined

export async function findClaudeExecutable(): Promise<string | null> {
  if (cached !== undefined) return cached

  for (const candidate of CANDIDATES) {
    if (candidate && existsSync(candidate)) {
      cached = candidate
      return cached
    }
  }

  try {
    const { stdout } = await execFileAsync('where.exe', ['claude'], {
      windowsHide: true,
      timeout: 5000
    })
    const first = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean)
    if (first && existsSync(first)) {
      cached = first
      return cached
    }
  } catch {
    // ignore
  }

  cached = null
  return null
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
