export type SessionStatus =
  | 'idle'
  | 'running'
  | 'waiting'
  | 'paused_limit'
  | 'resuming'
  | 'error'

export interface ClaudeSessionInfo {
  sessionId: string
  title: string
  cwd: string
  projectKey: string
  transcriptPath: string
  lastActivity: string | null
  gitBranch: string | null
  activePid: number | null
  kind: 'interactive' | 'background' | 'archived' | null
  /** Last model used in this session (alias or id), from transcript */
  lastModel: string | null
  /** Last permission mode used in this session, from transcript */
  lastPermissionMode: string | null
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  text: string
  timestamp: string
  toolName?: string
  meta?: string
}

export interface RateLimitInfo {
  status?: string
  resetsAt?: number | null
  utilization?: number | null
  rateLimitType?: string | null
  raw?: Record<string, unknown>
}

/** Plan quota window from Claude Code / Anthropic OAuth usage API (0–100%). */
export interface ClaudeUsageWindow {
  utilization: number
  resetsAt: string | null
}

export interface ClaudeUsageSnapshot {
  available: boolean
  reason: 'not_logged_in' | 'unauthorized' | 'fetch_failed' | null
  subscriptionType: string | null
  fiveHour: ClaudeUsageWindow | null
  sevenDay: ClaudeUsageWindow | null
  sevenDaySonnet: ClaudeUsageWindow | null
  fetchedAt: string
}

export interface SessionRuntimeState {
  sessionId: string
  status: SessionStatus
  autoResume: boolean
  model: string | null
  permissionMode: string
  tokensLabel: string | null
  durationLabel: string | null
  thinkingLabel: string | null
  rateLimit: RateLimitInfo | null
  resumeAt: string | null
  lastError: string | null
}

export interface SendPromptRequest {
  sessionId: string
  prompt: string
  cwd?: string
}

export interface NewSessionRequest {
  cwd: string
  prompt?: string
  name?: string
  permissionMode?: string
  model?: string
}

import type { SlashCommand } from './slashCommands'

export interface Api {
  listSessions: () => Promise<ClaudeSessionInfo[]>
  getTranscript: (sessionId: string, transcriptPath: string) => Promise<ChatMessage[]>
  openSession: (session: ClaudeSessionInfo, autoResume?: boolean) => Promise<SessionRuntimeState>
  closeSession: (sessionId: string) => Promise<void>
  sendPrompt: (req: SendPromptRequest) => Promise<void>
  cancelTurn: (sessionId: string) => Promise<SessionRuntimeState | null>
  newSession: (req: NewSessionRequest) => Promise<SessionRuntimeState>
  setAutoResume: (sessionId: string, enabled: boolean) => Promise<SessionRuntimeState>
  setModel: (sessionId: string, model: string | null) => Promise<SessionRuntimeState>
  setPermissionMode: (sessionId: string, mode: string) => Promise<SessionRuntimeState>
  getRuntime: (sessionId: string) => Promise<SessionRuntimeState | null>
  findClaude: () => Promise<string | null>
  getUsage: (force?: boolean) => Promise<ClaudeUsageSnapshot>
  pickFolder: () => Promise<string | null>
  listSlashCommands: (cwd?: string) => Promise<SlashCommand[]>
  onSessionEvent: (cb: (payload: SessionEvent) => void) => () => void
}

export type SessionEvent =
  | { type: 'runtime'; state: SessionRuntimeState }
  | { type: 'message'; sessionId: string; message: ChatMessage }
  | { type: 'tool'; sessionId: string; message: ChatMessage }
  | { type: 'sessions-changed' }
  | { type: 'log'; sessionId: string | null; text: string }
