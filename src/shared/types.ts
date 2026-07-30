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
  /** True when serving the last successful snapshot after a failed refresh. */
  stale?: boolean
}

/** Claude Code CLI auth (separate from the desktop Claude.app login). */
export interface ClaudeAuthStatus {
  loggedIn: boolean
  authMethod: string | null
  apiProvider: string | null
  credentialsEmpty: boolean
  message: string | null
}

export interface SessionRuntimeState {
  sessionId: string
  status: SessionStatus
  autoResume: boolean
  model: string | null
  permissionMode: string
  fastMode: boolean
  tokensLabel: string | null
  durationLabel: string | null
  thinkingLabel: string | null
  rateLimit: RateLimitInfo | null
  resumeAt: string | null
  lastError: string | null
  pendingPrompt: PendingUserPrompt | null
}

export interface AskOption {
  label: string
  description?: string
}

export interface AskQuestion {
  question: string
  header?: string
  options: AskOption[]
  multiSelect?: boolean
}

/** Claude Code is waiting for a choice (AskUserQuestion) or tool permission. */
export type PendingUserPrompt =
  | {
      kind: 'ask_user_question'
      requestId: string
      toolUseId?: string
      toolName: string
      questions: AskQuestion[]
      title?: string
      description?: string
    }
  | {
      kind: 'permission'
      requestId: string
      toolUseId?: string
      toolName: string
      input: Record<string, unknown>
      title?: string
      description?: string
      displayName?: string
    }

export interface PromptDecision {
  requestId: string
  behavior: 'allow' | 'deny'
  /** AskUserQuestion: question text → selected label (or comma-joined / array) */
  answers?: Record<string, string | string[]>
  message?: string
  updatedInput?: Record<string, unknown>
}

export interface SendPromptRequest {
  sessionId: string
  prompt: string
  cwd?: string
}

export interface NewSessionRequest {
  cwd: string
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
  respondToPrompt: (sessionId: string, decision: PromptDecision) => Promise<SessionRuntimeState | null>
  cancelTurn: (sessionId: string) => Promise<SessionRuntimeState | null>
  newSession: (req: NewSessionRequest) => Promise<SessionRuntimeState>
  deleteSession: (session: ClaudeSessionInfo) => Promise<void>
  setAutoResume: (sessionId: string, enabled: boolean) => Promise<SessionRuntimeState>
  setModel: (sessionId: string, model: string | null) => Promise<SessionRuntimeState>
  setPermissionMode: (sessionId: string, mode: string) => Promise<SessionRuntimeState>
  setFastMode: (sessionId: string, enabled: boolean) => Promise<SessionRuntimeState>
  getRuntime: (sessionId: string) => Promise<SessionRuntimeState | null>
  findClaude: () => Promise<string | null>
  getAuthStatus: () => Promise<ClaudeAuthStatus>
  startClaudeLogin: () => Promise<{ ok: boolean; message: string }>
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
  | { type: 'session-remapped'; from: string; to: string; state: SessionRuntimeState }
  | { type: 'log'; sessionId: string | null; text: string }
