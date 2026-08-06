/**
 * Packs the standalone `claude-manager` CLI into releases/.
 *
 * The bundle is plain JavaScript, so one archive works on Windows, Linux and
 * macOS — the launchers inside pick the app's Electron runtime when the archive
 * sits next to an installed Claude Code Manager, and Node otherwise.
 */

import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { version } = JSON.parse(
  await import('fs').then((fs) => fs.readFileSync(join(root, 'package.json'), 'utf8'))
)

const bundle = join(root, 'out', 'cli', 'claude-manager.cjs')
if (!existsSync(bundle)) {
  console.error('CLI bundle missing — run "npm run build:cli" first.')
  process.exit(1)
}

const name = `ClaudeCodeManager-CLI-${version}`
const stage = join(root, 'releases', name)
rmSync(stage, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })

copyFileSync(bundle, join(stage, 'claude-manager.cjs'))
copyFileSync(join(root, 'build', 'cli', 'claude-manager'), join(stage, 'claude-manager'))
copyFileSync(join(root, 'build', 'cli', 'claude-manager.cmd'), join(stage, 'claude-manager.cmd'))
chmodSync(join(stage, 'claude-manager'), 0o755)

writeFileSync(
  join(stage, 'README.txt'),
  [
    `claude-manager ${version} — Claude Code with 5-hour auto-resume`,
    '',
    'Requires: Claude Code (https://code.claude.com), and Node.js 22.12+',
    'unless Claude Code Manager (desktop) is installed alongside.',
    '',
    'Windows:',
    '  claude-manager.cmd install',
    '',
    'Linux / macOS:',
    '  sh ./claude-manager install',
    '',
    'Then follow the PATH instructions it prints, open a new terminal,',
    'cd into a project and run:  claude-manager',
    ''
  ].join('\n'),
  'utf8'
)

const archive = join(root, 'releases', `${name}.tar.gz`)
rmSync(archive, { force: true })
execFileSync('tar', ['-czf', archive, '-C', join(root, 'releases'), name], { stdio: 'inherit' })
rmSync(stage, { recursive: true, force: true })

console.log(`CLI package: ${archive}`)
