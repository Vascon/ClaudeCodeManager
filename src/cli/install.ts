/**
 * Puts a `claude-manager` launcher on the user's PATH.
 *
 * The launcher is a tiny script that re-invokes whatever runtime is running right
 * now — plain Node when installed from npm, or the app's bundled Electron in
 * `ELECTRON_RUN_AS_NODE` mode when installed from the desktop build. That second
 * case is what lets someone who only installed the GUI use the CLI without having
 * Node on their machine.
 */

import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { delimiter, dirname, join, resolve } from 'path'
import { homedir } from 'os'
import { SYM, accent, c } from './ui'

export interface ShimTarget {
  dir: string
  files: string[]
}

/** Absolute path of the bundled CLI entry that the launcher should run. */
function entryScript(): string {
  const fromArgv = process.argv[1]
  if (fromArgv && existsSync(fromArgv)) return resolve(fromArgv)
  return resolve(__filename)
}

function runtimeExecPath(): string {
  return process.execPath
}

function isElectronRuntime(): boolean {
  return Boolean(process.versions.electron)
}

export function shimDir(): string {
  if (process.env.CLAUDE_MANAGER_BIN_DIR?.trim()) return process.env.CLAUDE_MANAGER_BIN_DIR
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    return join(base, 'Programs', 'claude-manager')
  }
  return join(homedir(), '.local', 'bin')
}

function windowsScripts(exec: string, entry: string, electron: boolean): Record<string, string> {
  const setEnv = electron ? 'set "ELECTRON_RUN_AS_NODE=1"\r\n' : ''
  const setEnvPs = electron ? '$env:ELECTRON_RUN_AS_NODE = "1"\n' : ''
  return {
    'claude-manager.cmd': [
      '@echo off',
      'setlocal',
      setEnv.trimEnd(),
      `"${exec}" "${entry}" %*`,
      'endlocal'
    ]
      .filter(Boolean)
      .join('\r\n') + '\r\n',
    'claude-manager.ps1':
      `#!/usr/bin/env pwsh\n${setEnvPs}& "${exec}" "${entry}" @args\nexit $LASTEXITCODE\n`
  }
}

function posixScript(exec: string, entry: string, electron: boolean): string {
  const env = electron ? 'ELECTRON_RUN_AS_NODE=1 ' : ''
  return `#!/bin/sh\nexec ${env}"${exec}" "${entry}" "$@"\n`
}

export function installShim(): { target: ShimTarget; onPath: boolean } {
  const dir = shimDir()
  const exec = runtimeExecPath()
  const entry = entryScript()
  const electron = isElectronRuntime()

  mkdirSync(dir, { recursive: true })
  const files: string[] = []

  if (process.platform === 'win32') {
    for (const [name, body] of Object.entries(windowsScripts(exec, entry, electron))) {
      const path = join(dir, name)
      writeFileSync(path, body, 'utf8')
      files.push(path)
    }
  } else {
    const path = join(dir, 'claude-manager')
    writeFileSync(path, posixScript(exec, entry, electron), 'utf8')
    chmodSync(path, 0o755)
    files.push(path)
  }

  return { target: { dir, files }, onPath: dirOnPath(dir) }
}

export function uninstallShim(): ShimTarget {
  const dir = shimDir()
  const names =
    process.platform === 'win32'
      ? ['claude-manager.cmd', 'claude-manager.ps1']
      : ['claude-manager']
  const removed: string[] = []
  for (const name of names) {
    const path = join(dir, name)
    if (existsSync(path)) {
      rmSync(path)
      removed.push(path)
    }
  }
  return { dir, files: removed }
}

export function dirOnPath(dir: string): boolean {
  const parts = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const norm = (p: string): string => {
    const cleaned = p.replace(/\\/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned
  }
  return parts.map(norm).includes(norm(dir))
}

/** Copy-pasteable instructions for the one step this tool will not do itself. */
export function pathInstructions(dir: string): string {
  if (process.platform === 'win32') {
    return [
      c.bold('Add it to PATH (PowerShell, once):'),
      accent(
        `  [Environment]::SetEnvironmentVariable('Path', ` +
          `[Environment]::GetEnvironmentVariable('Path','User') + ';${dir}', 'User')`
      ),
      c.gray('  Then open a new terminal.')
    ].join('\n')
  }
  const rc = process.env.SHELL?.includes('zsh') ? '~/.zshrc' : '~/.bashrc'
  return [
    c.bold(`Add it to PATH (once, in ${rc}):`),
    accent(`  echo 'export PATH="${dir.replace(homedir(), '$HOME')}:$PATH"' >> ${rc}`),
    c.gray(`  Then run: source ${rc}`)
  ].join('\n')
}

export function describeInstall(result: ReturnType<typeof installShim>): string {
  const lines = [
    `${c.green(SYM.check)} Installed ${c.bold('claude-manager')}`,
    ...result.target.files.map((f) => c.gray(`  ${f}`)),
    ''
  ]
  if (result.onPath) {
    lines.push(c.gray(`${dirname(result.target.files[0] ?? '')} is already on PATH — run ${accent('claude-manager')} from any project.`))
  } else {
    lines.push(pathInstructions(result.target.dir))
  }
  return lines.join('\n')
}
