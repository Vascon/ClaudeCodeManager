import { existsSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { spawn, execFile } from 'child_process'
import { promisify } from 'util'
import { findClaudeExecutable } from './finder'
export { formatAuthFailureMessage, isAuthFailureMessage } from './authMessages'

const execFileAsync = promisify(execFile)

export type ClaudeAuthStatus = {
  loggedIn: boolean
  /** CLI reports auth method, e.g. claude.ai / apiKey / none */
  authMethod: string | null
  apiProvider: string | null
  /** True when ~/.claude/.credentials.json exists but access/refresh tokens are empty. */
  credentialsEmpty: boolean
  /** Human-readable hint for the UI. */
  message: string | null
}

type AuthStatusJson = {
  loggedIn?: boolean
  authMethod?: string
  apiProvider?: string
}

export async function getClaudeAuthStatus(): Promise<ClaudeAuthStatus> {
  const credentialsEmpty = hasEmptyCredentialsFile()
  const claude = await findClaudeExecutable()
  if (!claude) {
    return {
      loggedIn: false,
      authMethod: null,
      apiProvider: null,
      credentialsEmpty,
      message: 'Claude Code CLI not found. Install Claude Code first.'
    }
  }

  try {
    const { stdout } = await execFileAsync(claude, ['auth', 'status', '--json'], {
      windowsHide: true,
      timeout: 12000,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024
    })
    const raw = JSON.parse(stdout.trim()) as AuthStatusJson
    const loggedIn = Boolean(raw.loggedIn)
    if (loggedIn) {
      return {
        loggedIn: true,
        authMethod: raw.authMethod ?? null,
        apiProvider: raw.apiProvider ?? null,
        credentialsEmpty: false,
        message: null
      }
    }
    return {
      loggedIn: false,
      authMethod: raw.authMethod ?? 'none',
      apiProvider: raw.apiProvider ?? null,
      credentialsEmpty,
      message: credentialsEmpty
        ? 'Claude Code CLI OAuth tokens are missing. The desktop Claude app uses a separate login — sign in via Claude Code CLI.'
        : 'Claude Code CLI is not logged in. Run Login to authenticate.'
    }
  } catch {
    if (credentialsEmpty) {
      return {
        loggedIn: false,
        authMethod: null,
        apiProvider: null,
        credentialsEmpty: true,
        message:
          'Claude Code CLI OAuth tokens are missing. The desktop Claude app uses a separate login — sign in via Claude Code CLI.'
      }
    }
    return {
      loggedIn: false,
      authMethod: null,
      apiProvider: null,
      credentialsEmpty: false,
      message: 'Could not read Claude Code auth status. Try Login.'
    }
  }
}

/**
 * Opens an interactive `claude auth login` in a new console so the browser OAuth
 * flow can complete (print/headless mode cannot refresh empty tokens by itself).
 */
export async function startClaudeLogin(): Promise<{ ok: boolean; message: string }> {
  const claude = await findClaudeExecutable()
  if (!claude) {
    return { ok: false, message: 'Claude Code CLI not found' }
  }

  try {
    if (process.platform === 'win32') {
      // Visible console: login opens a browser and may print a code to paste.
      // `start` treats the first quoted arg as the window title.
      spawn(
        'cmd.exe',
        [
          '/c',
          'start',
          'Claude Code Login',
          'cmd.exe',
          '/k',
          `"${claude}" auth login --claudeai`
        ],
        { detached: true, stdio: 'ignore', windowsHide: false }
      ).unref()
    } else {
      spawn(claude, ['auth', 'login', '--claudeai'], {
        detached: true,
        stdio: 'ignore'
      }).unref()
    }
    return {
      ok: true,
      message: 'Opened Claude Code login. Complete sign-in in the browser, then return here.'
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : String(e)
    }
  }
}

/**
 * Terminal variant of {@link startClaudeLogin}: the CLI already owns a TTY, so the
 * OAuth flow runs inline instead of opening a second console window.
 */
export async function runClaudeLoginInteractive(): Promise<{ ok: boolean; message: string }> {
  const claude = await findClaudeExecutable()
  if (!claude) {
    return { ok: false, message: 'Claude Code CLI not found' }
  }

  return new Promise((resolve) => {
    const child = spawn(claude, ['auth', 'login', '--claudeai'], {
      stdio: 'inherit',
      windowsHide: false
    })
    child.on('error', (e) => resolve({ ok: false, message: e.message }))
    child.on('close', (code) =>
      resolve(
        code === 0
          ? { ok: true, message: 'Signed in to Claude Code.' }
          : { ok: false, message: `claude auth login exited with code ${code}` }
      )
    )
  })
}

function hasEmptyCredentialsFile(): boolean {
  const path = join(homedir(), '.claude', '.credentials.json')
  if (!existsSync(path)) return false
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as {
      claudeAiOauth?: { accessToken?: string; refreshToken?: string }
    }
    const oauth = raw.claudeAiOauth
    if (!oauth) return false
    const access = (oauth.accessToken ?? '').trim()
    const refresh = (oauth.refreshToken ?? '').trim()
    // File present with empty tokens = stale/broken store (common after CLI upgrades).
    return !access || !refresh
  } catch {
    return false
  }
}
