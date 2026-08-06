import { resolve } from 'path'
import { DEFAULT_PERMISSION_MODE } from '../shared/models'
import { accent, c } from './ui'

export interface CliArgs {
  /** Working directory the session runs in — like `claude`, this is where you are. */
  cwd: string
  model: string | null
  permissionMode: string
  autoResume: boolean
  fastMode: boolean
  verbose: boolean
  /** Resume a specific session id; empty string means "let me pick". */
  resume: string | null | undefined
  /** Resume the newest session for this directory. */
  continueLast: boolean
  /** One-shot prompt (`-p`), printed and exited — no REPL. */
  print: string | null
  /** Text typed after the flags: sent as the first prompt. */
  initialPrompt: string | null
  command: 'run' | 'help' | 'version' | 'install' | 'uninstall' | 'sessions' | 'usage' | 'doctor'
}

export class ArgError extends Error {}

const BOOL_OFF = new Set(['off', 'false', '0', 'no'])

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    cwd: process.cwd(),
    model: null,
    permissionMode: DEFAULT_PERMISSION_MODE,
    autoResume: true,
    fastMode: false,
    verbose: false,
    resume: undefined,
    continueLast: false,
    print: null,
    initialPrompt: null,
    command: 'run'
  }

  const rest: string[] = []
  let i = 0

  // Subcommands only count in first position, so `claude-manager usage limits`
  // still reads as a subcommand while `claude-manager fix the usage bug` does not.
  const sub = argv[0]
  if (sub && !sub.startsWith('-')) {
    const known: Record<string, CliArgs['command']> = {
      install: 'install',
      uninstall: 'uninstall',
      sessions: 'sessions',
      usage: 'usage',
      doctor: 'doctor'
    }
    if (known[sub]) {
      args.command = known[sub]
      i = 1
    }
  }

  for (; i < argv.length; i++) {
    const arg = argv[i]!
    const next = (): string => {
      const v = argv[++i]
      if (v === undefined) throw new ArgError(`${arg} needs a value`)
      return v
    }

    switch (arg) {
      case '-h':
      case '--help':
        args.command = 'help'
        break
      case '-v':
      case '--version':
        args.command = 'version'
        break
      case '-C':
      case '--cwd':
        args.cwd = resolve(next())
        break
      case '-m':
      case '--model':
        args.model = next()
        break
      case '--permission-mode':
        args.permissionMode = next()
        break
      case '--fast':
        args.fastMode = true
        break
      case '--verbose':
        args.verbose = true
        break
      case '--auto-resume':
        // Accepts an optional on/off so `--auto-resume off` reads naturally.
        if (argv[i + 1] && !argv[i + 1]!.startsWith('-') && isBoolWord(argv[i + 1]!)) {
          args.autoResume = !BOOL_OFF.has(argv[++i]!.toLowerCase())
        } else {
          args.autoResume = true
        }
        break
      case '--no-auto-resume':
        args.autoResume = false
        break
      case '-c':
      case '--continue':
        args.continueLast = true
        break
      case '-r':
      case '--resume':
        // `--resume` alone opens the picker; `--resume <id>` jumps straight in.
        args.resume = argv[i + 1] && !argv[i + 1]!.startsWith('-') ? argv[++i]! : ''
        break
      case '-p':
      case '--print':
        args.print = argv[i + 1] && !argv[i + 1]!.startsWith('-') ? argv[++i]! : ''
        break
      default:
        if (arg.startsWith('--') && arg.includes('=')) {
          const eq = arg.indexOf('=')
          argv.splice(i + 1, 0, arg.slice(eq + 1))
          argv[i] = arg.slice(0, eq)
          i--
          continue
        }
        if (arg.startsWith('-') && arg.length > 1) {
          throw new ArgError(`Unknown option: ${arg}`)
        }
        rest.push(arg)
    }
  }

  const trailing = rest.join(' ').trim()
  if (args.print !== null) {
    args.print = (args.print || trailing).trim() || null
    if (!args.print) throw new ArgError('-p needs a prompt (or pipe one on stdin)')
  } else if (trailing) {
    args.initialPrompt = trailing
  }

  return args
}

function isBoolWord(word: string): boolean {
  const w = word.toLowerCase()
  return BOOL_OFF.has(w) || w === 'on' || w === 'true' || w === '1' || w === 'yes'
}

export function helpText(version: string): string {
  const o = (flag: string, text: string): string => `  ${accent(flag.padEnd(26))}${text}`
  return [
    `${c.bold('claude-manager')} ${c.gray(version)} — Claude Code with 5-hour auto-resume`,
    '',
    c.bold('Usage'),
    `  ${accent('claude-manager')} ${c.gray('[options] [prompt]')}`,
    `  ${accent('claude-manager')} ${c.gray('<install|uninstall|sessions|usage|doctor> [options]')}`,
    '',
    `  Runs in the current directory, like ${accent('claude')}. Settings, cost-control options`,
    '  and auto-resume behaviour are shared with the Claude Code Manager desktop app.',
    '',
    c.bold('Options'),
    o('-c, --continue', 'Resume the newest session in this directory'),
    o('-r, --resume [id]', 'Resume a session (no id ⇒ pick from a list)'),
    o('-p, --print <prompt>', 'Run one prompt, print the reply, exit'),
    o('-m, --model <name>', 'opus · sonnet · haiku · fable · default · full id'),
    o('--permission-mode <m>', 'acceptEdits (default) · plan · manual · bypassPermissions · …'),
    o('--auto-resume [on|off]', 'Continue automatically after the 5-hour limit (default: on)'),
    o('--no-auto-resume', 'Pause on the limit and wait for you'),
    o('--fast', 'Fast mode'),
    o('-C, --cwd <dir>', 'Run in another directory'),
    o('--verbose', 'Show tool inputs, results and runner logs'),
    o('-h, --help', 'This help'),
    o('-v, --version', 'Version'),
    '',
    c.bold('Subcommands'),
    o('install', 'Put a claude-manager launcher on your PATH'),
    o('uninstall', 'Remove the launcher again'),
    o('sessions', 'List Claude Code sessions and exit'),
    o('usage', 'Print plan usage limits and exit'),
    o('doctor', 'Check the CLI, the login and the shared settings file'),
    '',
    c.bold('In the session'),
    `  ${c.gray('Type a prompt and press Enter. Slash commands Claude knows (/compact, /init,')}`,
    `  ${c.gray('/review …) are forwarded; /help lists the ones this manager handles itself.')}`,
    `  ${c.gray('Esc stops the current turn · Ctrl+C twice exits.')}`,
    ''
  ].join('\n')
}

export function sessionHelpText(): string {
  const o = (cmd: string, text: string): string => `  ${accent(cmd.padEnd(22))}${c.gray(text)}`
  return [
    c.bold('Manager commands'),
    o('/model [name]', 'Change model (no argument opens the picker)'),
    o('/mode [name]', 'Change permission mode'),
    o('/fast [on|off]', 'Toggle fast mode'),
    o('/auto-resume [on|off]', 'Toggle 5-hour auto-resume for this session'),
    o('/settings', 'Cost control shared with the desktop app'),
    o('/usage', 'Plan usage limits (5-hour / weekly)'),
    o('/status', 'Session, model, limit and login status'),
    o('/sessions', 'Switch to another session in this directory'),
    o('/resume [id]', 'Resume a session by id'),
    o('/new', 'Start a fresh session here'),
    o('/delete', 'Delete the current session transcript'),
    o('/login', 'Sign in to Claude Code'),
    o('/verbose', 'Toggle tool detail'),
    o('/clear', 'Clear the screen'),
    o('/help', 'This list'),
    o('/exit', 'Quit'),
    '',
    c.gray('  Anything else starting with / goes to Claude Code (/compact, /init, /review …).')
  ].join('\n')
}
