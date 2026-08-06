/**
 * `claude-manager` — the terminal front-end for Claude Code Manager.
 *
 * Like `claude`, it works on the directory you launched it from. Everything it
 * does goes through the same SessionManager the desktop app uses, so auto-resume,
 * limit preparation and cost-control settings behave identically in both.
 */

import { ArgError, helpText, parseArgs } from './args'
import { ManagerCli } from './app'
import { describeInstall, installShim, uninstallShim } from './install'
import { renderResumeSettings, renderSessionRow, renderUsage, shortCwd } from './render'
import { SYM, accent, c } from './ui'

/** Replaced at build time by vite.cli.config.ts; falls back when run from source. */
declare const __CLI_VERSION__: string | undefined
const VERSION = typeof __CLI_VERSION__ === 'string' ? __CLI_VERSION__ : 'dev'

async function main(): Promise<number> {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (e) {
    if (e instanceof ArgError) {
      process.stderr.write(`${c.red(`${SYM.cross} ${e.message}`)}\n\n${helpText(VERSION)}\n`)
      return 2
    }
    throw e
  }

  switch (args.command) {
    case 'help':
      process.stdout.write(`${helpText(VERSION)}\n`)
      return 0

    case 'version':
      process.stdout.write(`${VERSION}\n`)
      return 0

    case 'install': {
      process.stdout.write(`${describeInstall(installShim())}\n`)
      return 0
    }

    case 'uninstall': {
      const removed = uninstallShim()
      process.stdout.write(
        removed.files.length
          ? `${c.green(SYM.check)} Removed:\n${removed.files.map((f) => c.gray(`  ${f}`)).join('\n')}\n`
          : `${c.gray(`${SYM.system} Nothing to remove in ${removed.dir}.`)}\n`
      )
      return 0
    }

    case 'sessions':
      return listSessions(args.cwd)

    case 'usage':
      return printUsage()

    case 'doctor':
      return doctor(args.cwd)

    default:
      return new ManagerCli(args).run()
  }
}

/** These read-only subcommands need the manager but not a session. */
async function withManager<T>(fn: (m: import('../main/claude/sessionManager').SessionManager) => Promise<T>): Promise<T> {
  const { SessionManager } = await import('../main/claude/sessionManager')
  const manager = new SessionManager()
  try {
    return await fn(manager)
  } finally {
    await manager.dispose()
  }
}

async function listSessions(cwd: string): Promise<number> {
  return withManager(async (manager) => {
    const here = await manager.listSessionsForCwd(cwd)
    const all = here.length > 0 ? here : await manager.listSessions()
    if (all.length === 0) {
      process.stdout.write(`${c.gray(`${SYM.system} No Claude Code sessions found.`)}\n`)
      return 0
    }
    const scope = here.length > 0 ? shortCwd(cwd) : 'all projects'
    process.stdout.write(`${c.bold(`Sessions`)} ${c.gray(`(${scope})`)}\n`)
    all.slice(0, 30).forEach((s, i) => process.stdout.write(`${renderSessionRow(s, i)}\n`))
    process.stdout.write(
      `\n${c.gray(`Resume one with `)}${accent('claude-manager --resume <id>')}${c.gray(' or ')}${accent('claude-manager -c')}\n`
    )
    return 0
  })
}

async function printUsage(): Promise<number> {
  return withManager(async (manager) => {
    const snap = await manager.getUsage(true)
    process.stdout.write(`${renderUsage(snap)}\n`)
    return snap.available ? 0 : 1
  })
}

async function doctor(cwd: string): Promise<number> {
  const { getResumeSettings, getSettingsFilePath } = await import('../main/settingsStore')
  return withManager(async (manager) => {
    const claude = await manager.findClaude()
    const auth = await manager.getAuthStatus()
    const sessions = await manager.listSessionsForCwd(cwd)

    const ok = (label: string, value: string): string => `${c.green(SYM.check)} ${label.padEnd(22)}${c.gray(value)}`
    const bad = (label: string, value: string): string => `${c.red(SYM.cross)} ${label.padEnd(22)}${value}`

    const lines = [
      c.bold('claude-manager doctor'),
      claude ? ok('Claude Code CLI', claude) : bad('Claude Code CLI', 'not found — install from https://code.claude.com'),
      auth.loggedIn
        ? ok('Claude Code login', auth.authMethod ?? 'signed in')
        : bad('Claude Code login', auth.message ?? 'not signed in — run: claude-manager then /login'),
      ok('Working directory', cwd),
      ok('Sessions here', String(sessions.length)),
      ok('Shared settings', getSettingsFilePath()),
      ok('Node runtime', `${process.version}${process.versions.electron ? ` (electron ${process.versions.electron})` : ''}`),
      '',
      renderResumeSettings(getResumeSettings())
    ]
    process.stdout.write(`${lines.join('\n')}\n`)
    return claude && auth.loggedIn ? 0 : 1
  })
}

// Keep the process alive for the REPL; exit codes come from main().
void (async () => {
  try {
    process.exitCode = await main()
  } catch (e) {
    process.stderr.write(`${c.red(`${SYM.cross} ${e instanceof Error ? e.stack ?? e.message : String(e)}`)}\n`)
    process.exitCode = 1
  }
})()
