/**
 * Where the manager keeps its own state.
 *
 * The GUI and the CLI are separate processes that must read and write the *same*
 * settings file, so the location cannot come from Electron — the CLI has no
 * Electron. This reimplements Electron's `app.getPath('userData')` for the app
 * name below; the Electron main process still overrides it with the real value at
 * startup, which keeps the two in step even if Electron ever changes its rules.
 */

import { homedir } from 'os'
import { join } from 'path'

/** Must match package.json `name` / electron-builder `extraMetadata.name`. */
export const APP_DIR_NAME = 'claude-code-manager'

let override: string | null = null

/** Electron main calls this with `app.getPath('userData')`. */
export function setUserDataDir(dir: string): void {
  override = dir?.trim() ? dir : null
}

function appDataDir(): string {
  const home = homedir()
  if (process.platform === 'win32') {
    return process.env.APPDATA || join(home, 'AppData', 'Roaming')
  }
  if (process.platform === 'darwin') {
    return join(home, 'Library', 'Application Support')
  }
  return process.env.XDG_CONFIG_HOME || join(home, '.config')
}

export function getUserDataDir(): string {
  if (override) return override
  // Escape hatch for portable installs / tests.
  const fromEnv = process.env.CLAUDE_MANAGER_DATA_DIR
  if (fromEnv?.trim()) return fromEnv
  return join(appDataDir(), APP_DIR_NAME)
}
