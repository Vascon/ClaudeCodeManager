import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import type { SlashCommand } from '../../shared/slashCommands'

function readSkillName(dir: string): SlashCommand | null {
  const skillMd = join(dir, 'SKILL.md')
  const name = dir.split(/[\\/]/).filter(Boolean).pop()
  if (!name) return null

  let description = 'Project / user skill'
  if (existsSync(skillMd)) {
    try {
      const text = readFileSync(skillMd, 'utf8').slice(0, 2000)
      const desc = text.match(/^description:\s*["']?(.+?)["']?\s*$/im)?.[1]
      if (desc) description = desc.trim()
      else {
        const firstLine = text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l && !l.startsWith('#') && !l.startsWith('---'))
        if (firstLine) description = firstLine.slice(0, 120)
      }
    } catch {
      // ignore
    }
  }

  return {
    name: `/${name}`,
    description,
    source: 'skill'
  }
}

function skillsFromDir(root: string): SlashCommand[] {
  if (!existsSync(root)) return []
  let st
  try {
    st = statSync(root)
  } catch {
    return []
  }
  if (!st.isDirectory()) return []

  const out: SlashCommand[] = []
  for (const entry of readdirSync(root)) {
    const full = join(root, entry)
    try {
      if (!statSync(full).isDirectory()) continue
    } catch {
      continue
    }
    const cmd = readSkillName(full)
    if (cmd) out.push(cmd)
  }
  return out
}

function commandsFromMdDir(root: string): SlashCommand[] {
  if (!existsSync(root)) return []
  const out: SlashCommand[] = []
  for (const entry of readdirSync(root)) {
    if (!entry.endsWith('.md')) continue
    const name = entry.replace(/\.md$/i, '')
    out.push({
      name: `/${name}`,
      description: 'Custom slash command',
      source: 'skill',
      hasArgs: true
    })
  }
  return out
}

/** Discover skills/commands for a working directory (read-only, no persistence). */
export function discoverSlashCommands(cwd?: string): SlashCommand[] {
  const homes = [
    join(homedir(), '.claude', 'skills'),
    join(homedir(), '.claude', 'commands')
  ]
  const project = cwd
    ? [join(cwd, '.claude', 'skills'), join(cwd, '.claude', 'commands')]
    : []

  const all: SlashCommand[] = []
  for (const dir of [...project, ...homes]) {
    if (dir.endsWith('skills')) all.push(...skillsFromDir(dir))
    else all.push(...commandsFromMdDir(dir))
  }
  return all
}
