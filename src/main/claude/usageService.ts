import { existsSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import type { ClaudeUsageSnapshot, ClaudeUsageWindow } from '../../shared/types'

const execFileAsync = promisify(execFile)

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
/** Longer TTL — OAuth /usage is rate-limited; frequent polls blank the sidebar. */
const CACHE_TTL_MS = 180_000
const BETA_HEADER = 'oauth-2025-04-20'

interface OAuthCreds {
  accessToken: string
  subscriptionType?: string | null
  expiresAt?: number | null
}

interface RawWindow {
  utilization?: number | null
  used_percentage?: number | null
  resets_at?: string | number | null
}

interface RawUsageResponse {
  five_hour?: RawWindow | null
  seven_day?: RawWindow | null
  seven_day_sonnet?: RawWindow | null
  seven_day_opus?: RawWindow | null
}

let cache: { at: number; value: ClaudeUsageSnapshot } | null = null
let lastGood: ClaudeUsageSnapshot | null = null
let inFlight: Promise<ClaudeUsageSnapshot> | null = null

/** Last known snapshot without hitting the network (may be stale). */
export function getCachedClaudeUsage(): ClaudeUsageSnapshot | null {
  if (cache?.value) return cache.value
  if (lastGood) return lastGood
  return null
}

export async function getClaudeUsage(force = false): Promise<ClaudeUsageSnapshot> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.value
  }
  // Prefer serving a warm cache over a forced refresh that often 429s mid-pause.
  if (force && cache?.value?.available && cache.value.fiveHour?.resetsAt) {
    // Still refresh in background when TTL expired, but return cache immediately via...
    // Actually callers that pass force need fresh data. Fall through to fetch, but on
    // failure keep last good (below).
  }
  if (inFlight) return inFlight

  inFlight = fetchUsage()
    .then((value) => {
      if (value.available) {
        lastGood = value
        cache = { at: Date.now(), value }
        return value
      }
      if (value.reason === 'fetch_failed') {
        const keep = lastGood?.available ? lastGood : cache?.value?.available ? cache.value : null
        if (keep) {
          const stale: ClaudeUsageSnapshot = {
            ...keep,
            reason: 'fetch_failed',
            fetchedAt: value.fetchedAt,
            stale: true
          }
          cache = { at: Date.now(), value: stale }
          return stale
        }
      }
      cache = { at: Date.now(), value }
      return value
    })
    .finally(() => {
      inFlight = null
    })

  return inFlight
}

async function fetchUsage(): Promise<ClaudeUsageSnapshot> {
  const fetchedAt = new Date().toISOString()
  const creds = await readOAuthCredentials()
  if (!creds?.accessToken) {
    return {
      available: false,
      reason: 'not_logged_in',
      subscriptionType: null,
      fiveHour: null,
      sevenDay: null,
      sevenDaySonnet: null,
      fetchedAt
    }
  }

  try {
    const res = await fetch(USAGE_URL, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${creds.accessToken}`,
        'anthropic-beta': BETA_HEADER,
        'User-Agent': 'claude-code-manager/1.0'
      }
    })

    if (res.status === 401 || res.status === 403) {
      return {
        available: false,
        reason: 'unauthorized',
        subscriptionType: creds.subscriptionType ?? null,
        fiveHour: null,
        sevenDay: null,
        sevenDaySonnet: null,
        fetchedAt
      }
    }

    if (!res.ok) {
      return {
        available: false,
        reason: 'fetch_failed',
        subscriptionType: creds.subscriptionType ?? null,
        fiveHour: null,
        sevenDay: null,
        sevenDaySonnet: null,
        fetchedAt
      }
    }

    const data = (await res.json()) as RawUsageResponse
    return {
      available: true,
      reason: null,
      subscriptionType: creds.subscriptionType ?? null,
      fiveHour: normalizeWindow(data.five_hour),
      sevenDay: normalizeWindow(data.seven_day),
      sevenDaySonnet: normalizeWindow(data.seven_day_sonnet),
      fetchedAt
    }
  } catch {
    return {
      available: false,
      reason: 'fetch_failed',
      subscriptionType: creds.subscriptionType ?? null,
      fiveHour: null,
      sevenDay: null,
      sevenDaySonnet: null,
      fetchedAt
    }
  }
}

function normalizeWindow(raw: RawWindow | null | undefined): ClaudeUsageWindow | null {
  if (!raw || typeof raw !== 'object') return null
  const utilRaw = raw.utilization ?? raw.used_percentage
  if (typeof utilRaw !== 'number' || Number.isNaN(utilRaw)) return null

  // OAuth /usage returns percentages in 0–100 (e.g. 1.0 means 1%, not 100%).
  const utilization = utilRaw

  let resetsAt: string | null = null
  const r = raw.resets_at
  if (typeof r === 'string' && r.trim()) {
    resetsAt = r
  } else if (typeof r === 'number' && Number.isFinite(r)) {
    const ms = r > 1e12 ? r : r * 1000
    resetsAt = new Date(ms).toISOString()
  }

  return {
    utilization: Math.max(0, Math.min(100, utilization)),
    resetsAt
  }
}

async function readOAuthCredentials(): Promise<OAuthCreds | null> {
  const fromFile = readCredentialsFile()
  if (fromFile) return fromFile

  if (process.platform === 'darwin') {
    return readCredentialsKeychain()
  }
  return null
}

function readCredentialsFile(): OAuthCreds | null {
  const path = join(homedir(), '.claude', '.credentials.json')
  if (!existsSync(path)) return null
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as {
      claudeAiOauth?: {
        accessToken?: string
        subscriptionType?: string
        expiresAt?: number
      }
    }
    const oauth = raw.claudeAiOauth
    if (!oauth?.accessToken) return null
    return {
      accessToken: oauth.accessToken,
      subscriptionType: oauth.subscriptionType ?? null,
      expiresAt: oauth.expiresAt ?? null
    }
  } catch {
    return null
  }
}

async function readCredentialsKeychain(): Promise<OAuthCreds | null> {
  try {
    const { stdout } = await execFileAsync(
      'security',
      ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
      { timeout: 5000, encoding: 'utf8' }
    )
    const raw = JSON.parse(stdout.trim()) as {
      claudeAiOauth?: {
        accessToken?: string
        subscriptionType?: string
        expiresAt?: number
      }
    }
    const oauth = raw.claudeAiOauth
    if (!oauth?.accessToken) return null
    return {
      accessToken: oauth.accessToken,
      subscriptionType: oauth.subscriptionType ?? null,
      expiresAt: oauth.expiresAt ?? null
    }
  } catch {
    return null
  }
}
