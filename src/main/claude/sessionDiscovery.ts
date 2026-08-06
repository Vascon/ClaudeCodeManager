import { readdirSync, readFileSync, statSync, existsSync, openSync, readSync, closeSync, unlinkSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import type { ClaudeSessionInfo } from '../../shared/types'
import { normalizeModelId } from '../../shared/slashCommands'
import { runClaudeJson } from './finder'

interface ActiveAgent {
  pid?: number
  cwd?: string
  kind?: string
  startedAt?: number
  sessionId?: string
  name?: string
}

function claudeHome(): string {
  return join(homedir(), '.claude')
}

function projectsRoot(): string {
  return join(claudeHome(), 'projects')
}

function sessionsRoot(): string {
  return join(claudeHome(), 'sessions')
}

function readTailLines(filePath: string, maxBytes = 256_000): string[] {
  const stat = statSync(filePath)
  const size = stat.size
  const start = Math.max(0, size - maxBytes)
  const fd = openSync(filePath, 'r')
  try {
    const buf = Buffer.alloc(size - start)
    readSync(fd, buf, 0, buf.length, start)
    const text = buf.toString('utf8')
    const lines = text.split(/\r?\n/).filter(Boolean)
    if (start > 0 && lines.length > 0) lines.shift()
    return lines
  } finally {
    closeSync(fd)
  }
}

function extractMeta(transcriptPath: string): {
  title: string
  cwd: string
  gitBranch: string | null
  lastActivity: string | null
  lastModel: string | null
  lastPermissionMode: string | null
} {
  let customTitle: string | null = null
  let aiTitle: string | null = null
  let cwd = ''
  let gitBranch: string | null = null
  let lastActivity: string | null = null
  let firstUser: string | null = null
  let lastModel: string | null = null
  let lastPermissionMode: string | null = null

  const lines = readTailLines(transcriptPath)
  for (const line of lines) {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>
      const type = obj.type as string | undefined
      if (type === 'custom-title' && typeof obj.customTitle === 'string') {
        customTitle = obj.customTitle
      } else if (type === 'ai-title' && typeof obj.aiTitle === 'string') {
        aiTitle = obj.aiTitle
      } else if (type === 'user' || type === 'assistant') {
        if (typeof obj.cwd === 'string' && obj.cwd) cwd = obj.cwd
        if (typeof obj.gitBranch === 'string') gitBranch = obj.gitBranch
        if (typeof obj.timestamp === 'string') lastActivity = obj.timestamp
        if (typeof obj.permissionMode === 'string' && obj.permissionMode) {
          lastPermissionMode = obj.permissionMode
        }

        const msg = obj.message as { content?: unknown; model?: string } | undefined
        if (type === 'assistant' && typeof msg?.model === 'string' && msg.model) {
          lastModel = normalizeModelId(msg.model)
        }

        if (!firstUser && type === 'user') {
          const content = msg?.content
          if (typeof content === 'string') firstUser = content.slice(0, 80)
          else if (Array.isArray(content)) {
            const textBlock = content.find(
              (b) => b && typeof b === 'object' && (b as { type?: string }).type === 'text'
            ) as { text?: string } | undefined
            if (textBlock?.text) firstUser = textBlock.text.slice(0, 80)
          }
        }
      }
    } catch {
      // skip bad lines
    }
  }

  // Also scan head for first user prompt if title still missing
  if (!customTitle && !aiTitle && !firstUser) {
    try {
      const head = readFileSync(transcriptPath, 'utf8').split(/\r?\n/).slice(0, 40)
      for (const line of head) {
        try {
          const obj = JSON.parse(line) as Record<string, unknown>
          if (obj.type === 'user') {
            const msg = obj.message as { content?: unknown } | undefined
            const content = msg?.content
            if (typeof content === 'string') {
              firstUser = content.slice(0, 80)
              if (typeof obj.cwd === 'string') cwd = cwd || obj.cwd
              break
            }
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }

  const title = (customTitle || aiTitle || firstUser || 'Untitled session').replace(/\s+/g, ' ').trim()
  return { title, cwd, gitBranch, lastActivity, lastModel, lastPermissionMode }
}

function listActiveFromDisk(): Map<string, ActiveAgent> {
  const map = new Map<string, ActiveAgent>()
  const root = sessionsRoot()
  if (!existsSync(root)) return map
  for (const name of readdirSync(root)) {
    if (!name.endsWith('.json')) continue
    try {
      const raw = JSON.parse(readFileSync(join(root, name), 'utf8')) as ActiveAgent
      if (raw.sessionId) map.set(raw.sessionId, raw)
    } catch {
      // ignore
    }
  }
  return map
}

async function loadActiveAgents(): Promise<Map<string, ActiveAgent>> {
  try {
    const agents = await runClaudeJson<ActiveAgent[]>(['agents', '--json', '--all'], {
      timeoutMs: 10000
    })
    const map = new Map<string, ActiveAgent>()
    for (const a of agents ?? []) {
      if (a.sessionId) map.set(a.sessionId, a)
    }
    if (map.size > 0) return map
  } catch {
    // fall through
  }
  return listActiveFromDisk()
}

export async function discoverSessions(): Promise<ClaudeSessionInfo[]> {
  const root = projectsRoot()
  const active = await loadActiveAgents()
  const results: ClaudeSessionInfo[] = []

  if (!existsSync(root)) return results

  for (const projectKey of readdirSync(root)) {
    const projectDir = join(root, projectKey)
    let st
    try {
      st = statSync(projectDir)
    } catch {
      continue
    }
    if (!st.isDirectory()) continue

    for (const file of readdirSync(projectDir)) {
      if (!file.endsWith('.jsonl')) continue
      const sessionId = file.replace(/\.jsonl$/, '')
      const transcriptPath = join(projectDir, file)
      let meta
      try {
        meta = extractMeta(transcriptPath)
      } catch {
        continue
      }

      const agent = active.get(sessionId)
      const cwd =
        meta.cwd ||
        agent?.cwd ||
        decodeProjectKey(projectKey)

      results.push({
        sessionId,
        title: meta.title || agent?.name || sessionId.slice(0, 8),
        cwd,
        projectKey,
        transcriptPath,
        lastActivity: meta.lastActivity,
        gitBranch: meta.gitBranch,
        activePid: agent?.pid ?? null,
        kind: (agent?.kind as ClaudeSessionInfo['kind']) ?? (agent ? 'interactive' : 'archived'),
        lastModel: meta.lastModel,
        lastPermissionMode: meta.lastPermissionMode
      })
    }
  }

  results.sort((a, b) => {
    const ta = a.lastActivity ? Date.parse(a.lastActivity) : 0
    const tb = b.lastActivity ? Date.parse(b.lastActivity) : 0
    if (tb !== ta) return tb - ta
    const aa = a.activePid ? 1 : 0
    const ba = b.activePid ? 1 : 0
    return ba - aa
  })

  return results
}

/** Delete a Claude Code session transcript (and optional agent sidecar). */
export function deleteSessionFiles(session: Pick<ClaudeSessionInfo, 'sessionId' | 'transcriptPath'>): void {
  const transcriptPath = session.transcriptPath?.trim()
  if (transcriptPath && existsSync(transcriptPath)) {
    unlinkSync(transcriptPath)
  }

  const agentPath = join(sessionsRoot(), `${session.sessionId}.json`)
  if (existsSync(agentPath)) {
    unlinkSync(agentPath)
  }
}

/**
 * Claude encodes the project path into the directory name by replacing every
 * separator with `-`: `C--Projects-infra-config`, `-home-me-projects-infra`.
 *
 * Lossy by nature (a folder named `my-app` is indistinguishable from `my/app`),
 * so this is only a fallback for transcripts that carry no `cwd`.
 */
function decodeProjectKey(key: string): string {
  // Windows: C--Projects-foo -> C:\Projects\foo
  if (/^[A-Za-z]--/.test(key)) {
    const drive = key[0]
    const rest = key.slice(3).replace(/-/g, '\\')
    return `${drive}:\\${rest}`
  }
  // POSIX: -home-me-projects-foo -> /home/me/projects/foo
  if (key.startsWith('-')) {
    return `/${key.slice(1).replace(/-/g, '/')}`
  }
  return key
}
