import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChatMessage,
  ClaudeSessionInfo,
  ClaudeUsageSnapshot,
  ClaudeUsageWindow,
  SessionEvent,
  SessionRuntimeState
} from '../../shared/types'
import { filterSlashCommands, type SlashCommand } from '../../shared/slashCommands'
import { AutoResumeIcon, IconPlus, IconRefresh, IconSend, IconStop, IconFolder, IconSpark } from './icons'

const MODELS = [
  { value: '', label: 'Default model' },
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'haiku', label: 'Haiku' },
  { value: 'fable', label: 'Fable' }
]

const MODES = [
  { value: 'acceptEdits', label: 'acceptEdits' },
  { value: 'auto', label: 'auto' },
  { value: 'plan', label: 'plan' },
  { value: 'manual', label: 'manual' },
  { value: 'dontAsk', label: 'dontAsk' },
  { value: 'bypassPermissions', label: 'bypassPermissions' }
]

type OpenTab = {
  session: ClaudeSessionInfo
  messages: ChatMessage[]
  runtime: SessionRuntimeState | null
}

export default function App() {
  const [sessions, setSessions] = useState<ClaudeSessionInfo[]>([])
  const [tabs, setTabs] = useState<Record<string, OpenTab>>({})
  const [activeId, setActiveId] = useState<string | null>(null)
  const [prompt, setPrompt] = useState('')
  const [claudePath, setClaudePath] = useState<string | null>(null)
  const [usage, setUsage] = useState<ClaudeUsageSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [showNew, setShowNew] = useState(false)
  const [newCwd, setNewCwd] = useState('')
  const [newPrompt, setNewPrompt] = useState('')
  const [newModel, setNewModel] = useState('')
  const [newMode, setNewMode] = useState('acceptEdits')
  const [extraSlash, setExtraSlash] = useState<SlashCommand[]>([])
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashOpen, setSlashOpen] = useState(false)
  const chatRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const active = activeId ? tabs[activeId] : null

  const slashMatches = useMemo(() => {
    if (!slashOpen) return []
    const m = prompt.match(/^(\/[^\s]*)$/)
    if (!m) return []
    return filterSlashCommands(m[1], extraSlash)
  }, [prompt, slashOpen, extraSlash])

  useEffect(() => {
    setSlashIndex(0)
  }, [prompt, slashOpen])

  useEffect(() => {
    const cwd = active?.session.cwd
    if (!cwd) {
      setExtraSlash([])
      return
    }
    void window.api.listSlashCommands(cwd).then(setExtraSlash).catch(() => setExtraSlash([]))
  }, [active?.session.cwd])

  const patchRuntime = useCallback((sessionId: string, runtime: SessionRuntimeState) => {
    setTabs((prev) => {
      const tab = prev[sessionId]
      if (!tab) return prev
      return { ...prev, [sessionId]: { ...tab, runtime } }
    })
  }, [])

  const refreshSessions = useCallback(async () => {
    try {
      const list = await window.api.listSessions()
      setSessions(list)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  const refreshUsage = useCallback(async (force = false) => {
    try {
      const snap = await window.api.getUsage(force)
      setUsage(snap)
    } catch {
      setUsage(null)
    }
  }, [])

  useEffect(() => {
    void window.api.findClaude().then(setClaudePath)
    void refreshSessions()
    void refreshUsage()
    const sessionsTimer = setInterval(() => void refreshSessions(), 8000)
    const usageTimer = setInterval(() => void refreshUsage(), 60_000)
    const onFocus = () => void refreshUsage()
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(sessionsTimer)
      clearInterval(usageTimer)
      window.removeEventListener('focus', onFocus)
    }
  }, [refreshSessions, refreshUsage])

  useEffect(() => {
    return window.api.onSessionEvent((event: SessionEvent) => {
      if (event.type === 'sessions-changed') {
        void refreshSessions()
        return
      }
      if (event.type === 'runtime') {
        patchRuntime(event.state.sessionId, event.state)
        if (event.state.status === 'paused_limit') {
          void refreshUsage(true)
        }
        return
      }
      if (event.type === 'message' || event.type === 'tool') {
        setTabs((prev) => {
          const tab = prev[event.sessionId]
          if (!tab) return prev
          const exists = tab.messages.some((m) => m.id === event.message.id)
          if (exists) return prev
          return {
            ...prev,
            [event.sessionId]: {
              ...tab,
              messages: [...tab.messages, event.message]
            }
          }
        })
      }
    })
  }, [refreshSessions, patchRuntime, refreshUsage])

  useEffect(() => {
    if (!stickToBottom.current || !chatRef.current) return
    chatRef.current.scrollTop = chatRef.current.scrollHeight
  }, [active?.messages.length, activeId])

  const ensureTab = async (session: ClaudeSessionInfo): Promise<OpenTab> => {
    const existing = tabs[session.sessionId]
    if (existing) {
      const runtime = await window.api.openSession(session, existing.runtime?.autoResume ?? false)
      const tab = { ...existing, runtime }
      setTabs((prev) => ({ ...prev, [session.sessionId]: tab }))
      return tab
    }

    const [runtime, messages] = await Promise.all([
      window.api.openSession(session, false),
      window.api.getTranscript(session.sessionId, session.transcriptPath)
    ])
    const tab: OpenTab = { session, messages, runtime }
    setTabs((prev) => ({ ...prev, [session.sessionId]: tab }))
    return tab
  }

  const openSession = async (session: ClaudeSessionInfo) => {
    setError(null)
    setActiveId(session.sessionId)
    stickToBottom.current = true
    setBusy(true)
    try {
      await ensureTab(session)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const toggleAutoResume = async (session: ClaudeSessionInfo) => {
    setError(null)
    try {
      await ensureTab(session)
      const runtime = await window.api.getRuntime(session.sessionId)
      const next = !(runtime?.autoResume ?? false)
      const state = await window.api.setAutoResume(session.sessionId, next)
      setTabs((prev) => {
        const t = prev[session.sessionId]
        if (!t) return prev
        return { ...prev, [session.sessionId]: { ...t, runtime: state } }
      })
      setActiveId(session.sessionId)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const changeModel = async (sessionId: string, model: string) => {
    try {
      const state = await window.api.setModel(sessionId, model || null)
      patchRuntime(sessionId, state)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const changeMode = async (sessionId: string, mode: string) => {
    try {
      const state = await window.api.setPermissionMode(sessionId, mode)
      patchRuntime(sessionId, state)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const applySlash = (cmd: SlashCommand) => {
    const next = cmd.hasArgs ? `${cmd.name} ` : cmd.name
    setPrompt(next)
    setSlashOpen(false)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      const pos = next.length
      el.setSelectionRange(pos, pos)
    })
  }

  const send = async () => {
    if (!active || !prompt.trim()) return
    if (slashOpen && slashMatches.length > 0) {
      applySlash(slashMatches[Math.min(slashIndex, slashMatches.length - 1)]!)
      return
    }
    const text = prompt.trim()
    setPrompt('')
    setSlashOpen(false)
    setError(null)
    setBusy(true)
    stickToBottom.current = true
    try {
      await window.api.sendPrompt({
        sessionId: active.session.sessionId,
        prompt: text,
        cwd: active.session.cwd
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    if (!active) return
    setError(null)
    try {
      const state = await window.api.cancelTurn(active.session.sessionId)
      if (state) patchRuntime(active.session.sessionId, state)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const createSession = async () => {
    if (!newCwd.trim()) return
    setShowNew(false)
    setBusy(true)
    setError(null)
    try {
      const state = await window.api.newSession({
        cwd: newCwd.trim(),
        prompt: newPrompt.trim() || undefined,
        permissionMode: newMode,
        model: newModel || undefined
      })
      if (newModel) await window.api.setModel(state.sessionId, newModel)
      await window.api.setPermissionMode(state.sessionId, newMode)
      const info: ClaudeSessionInfo = {
        sessionId: state.sessionId,
        title: newPrompt.trim().slice(0, 60) || 'New session',
        cwd: newCwd.trim(),
        projectKey: '',
        transcriptPath: '',
        lastActivity: new Date().toISOString(),
        gitBranch: null,
        activePid: null,
        kind: 'interactive',
        lastModel: newModel || null,
        lastPermissionMode: newMode
      }
      const runtime = (await window.api.getRuntime(state.sessionId)) ?? state
      setTabs((prev) => ({
        ...prev,
        [state.sessionId]: {
          session: info,
          messages: newPrompt.trim()
            ? [
                {
                  id: `seed-${Date.now()}`,
                  role: 'user',
                  text: newPrompt.trim(),
                  timestamp: new Date().toISOString()
                }
              ]
            : [],
          runtime
        }
      }))
      setActiveId(state.sessionId)
      setNewPrompt('')
      void refreshSessions()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const onChatScroll = () => {
    const el = chatRef.current
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    stickToBottom.current = distance < 80
  }

  const statusLabel = useMemo(() => {
    const r = active?.runtime
    if (!r) return null
    if (r.status === 'paused_limit' && r.resumeAt) {
      return `paused until ${new Date(r.resumeAt).toLocaleTimeString()}`
    }
    if (r.thinkingLabel) return r.thinkingLabel
    if (r.status === 'running') return 'working…'
    if (r.status === 'resuming') return 'resuming…'
    return null
  }, [active?.runtime])

  const isWorking =
    active?.runtime?.status === 'running' ||
    active?.runtime?.status === 'resuming' ||
    active?.runtime?.status === 'waiting'

  const modelOptions = useMemo(() => {
    const opts = [...MODELS]
    const current = active?.runtime?.model
    if (current && !opts.some((o) => o.value === current)) {
      opts.push({ value: current, label: current })
    }
    return opts
  }, [active?.runtime?.model])

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="sidebar-top">
          <div className="action-list" style={{ paddingTop: 14 }}>
            <button className="action-item" onClick={() => setShowNew(true)}>
              <IconPlus />
              New session
            </button>
            <button className="action-item" onClick={() => void refreshSessions()}>
              <IconRefresh />
              Refresh sessions
            </button>
          </div>

          <div className="recents-header">
            <span>Recents</span>
            <span>{sessions.length}</span>
          </div>
        </div>

        <div className="session-list">
          {sessions.map((s) => {
            const tab = tabs[s.sessionId]
            const autoOn = tab?.runtime?.autoResume ?? false
            const paused = tab?.runtime?.status === 'paused_limit'
            return (
              <div key={s.sessionId} className="session-row">
                <button
                  className={`session-item ${activeId === s.sessionId ? 'active' : ''}`}
                  onClick={() => void openSession(s)}
                  title={s.cwd}
                >
                  <div className="session-title">
                    {s.activePid ? <span className="dot-live" /> : null}
                    {s.title}
                  </div>
                  <div className="session-meta">
                    <span>{folderName(s.cwd)}</span>
                    {s.gitBranch ? <span>· {s.gitBranch}</span> : null}
                  </div>
                </button>
                <button
                  type="button"
                  className={`auto-resume-btn ${autoOn ? 'on' : ''} ${paused && autoOn ? 'paused' : ''}`}
                  title={
                    autoOn
                      ? 'Auto-resume after 5h limit: ON — click to disable'
                      : 'Auto-resume after 5h limit: OFF — click to enable'
                  }
                  onClick={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    void toggleAutoResume(s)
                  }}
                >
                  <AutoResumeIcon active={autoOn} />
                </button>
              </div>
            )
          })}
        </div>

        <div className="sidebar-footer">
          <div className="sidebar-footer-brand">
            <div className="avatar">CC</div>
            <div style={{ minWidth: 0 }}>
              <div style={{ color: 'var(--text)' }}>Claude Code Manager</div>
              <div className="sidebar-footer-status">
                {claudePath ? 'CLI connected' : 'Claude CLI not found'}
                {usage?.subscriptionType ? (
                  <span className="sidebar-footer-plan"> · {formatPlan(usage.subscriptionType)}</span>
                ) : null}
              </div>
            </div>
          </div>
          {usage?.available ? (
            <div className="usage-panel" title="Claude Code plan usage">
              {usage.fiveHour ? (
                <UsageRow label="5h" window={usage.fiveHour} />
              ) : null}
              {usage.sevenDay ? (
                <UsageRow label="7d" window={usage.sevenDay} />
              ) : null}
              {usage.sevenDaySonnet && usage.sevenDaySonnet.utilization > 0 ? (
                <UsageRow label="Sonnet" window={usage.sevenDaySonnet} />
              ) : null}
            </div>
          ) : usage && usage.reason === 'not_logged_in' ? (
            <div className="usage-panel usage-panel-empty">Sign in via Claude Code to see limits</div>
          ) : null}
        </div>
      </aside>

      <main className="main">
        {active ? (
          <>
            <header className="main-header">
              <div className="main-title">{active.session.title}</div>
              <span className="chip">{folderName(active.session.cwd)}</span>
              {active.runtime?.autoResume ? (
                <span className="chip" style={{ color: 'var(--accent)' }}>
                  auto-resume
                </span>
              ) : null}
              <div className="header-spacer" />
              {isWorking ? (
                <button
                  type="button"
                  className="icon-btn"
                  title="Stop current turn (Esc)"
                  onClick={() => void cancel()}
                  style={{ color: '#f5b0b4' }}
                >
                  <IconStop />
                </button>
              ) : null}
              <button
                type="button"
                className={`icon-btn ${active.runtime?.autoResume ? 'active' : ''}`}
                title="Toggle 5-hour auto-resume"
                onClick={() => void toggleAutoResume(active.session)}
              >
                <AutoResumeIcon active={!!active.runtime?.autoResume} />
              </button>
            </header>

            {active.runtime?.status === 'paused_limit' ? (
              <div className="banner">
                Usage limit pause
                {active.runtime.resumeAt
                  ? ` — resume at ${new Date(active.runtime.resumeAt).toLocaleString()}`
                  : ''}
                {active.runtime.autoResume
                  ? '. Auto-resume is armed.'
                  : '. Turn on the hourglass icon to continue automatically.'}
              </div>
            ) : null}

            {error ? <div className="banner error">{error}</div> : null}

            <div className="chat" ref={chatRef} onScroll={onChatScroll}>
              <div className="chat-inner">
                {active.messages.length === 0 ? (
                  <div className="empty">
                    <h2>Session ready</h2>
                    <p>Send a message to resume this Claude Code session via the local CLI.</p>
                  </div>
                ) : (
                  active.messages.map((m) => (
                    <div key={m.id} className={`msg ${m.role}`}>
                      <div className="msg-role">
                        {m.role === 'user'
                          ? 'You'
                          : m.role === 'assistant'
                            ? 'Claude'
                            : m.role === 'tool'
                              ? m.meta || 'Tool'
                              : 'System'}
                      </div>
                      <div className={`msg-body ${m.role === 'tool' ? 'tool-block' : ''}`}>{m.text}</div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="status-row">
              {statusLabel ? (
                <>
                  <IconSpark />
                  <span>{active.runtime?.durationLabel}</span>
                  <span>{active.runtime?.tokensLabel}</span>
                  <span>{statusLabel}</span>
                </>
              ) : (
                <span style={{ opacity: 0.5 }}>Ready</span>
              )}
            </div>

            <div className="footer">
              <div className="composer-wrap">
                <div className="git-bar">
                  <span>{folderName(active.session.cwd)}</span>
                  {active.session.gitBranch ? <span>{active.session.gitBranch}</span> : null}
                  <span style={{ opacity: 0.5 }}>{active.session.sessionId.slice(0, 8)}</span>
                </div>
                <div className="composer">
                  {slashOpen && slashMatches.length > 0 ? (
                    <div className="slash-menu" role="listbox">
                      {slashMatches.map((cmd, i) => (
                        <button
                          key={cmd.name}
                          type="button"
                          className={`slash-item ${i === slashIndex ? 'active' : ''}`}
                          onMouseDown={(e) => {
                            e.preventDefault()
                            applySlash(cmd)
                          }}
                          onMouseEnter={() => setSlashIndex(i)}
                        >
                          <span className="slash-name">{cmd.name}</span>
                          <span className="slash-desc">{cmd.description}</span>
                          <span className="slash-src">{cmd.source}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <textarea
                    ref={textareaRef}
                    value={prompt}
                    placeholder="Message Claude…  type / for commands"
                    rows={2}
                    disabled={active.runtime?.status === 'paused_limit'}
                    onChange={(e) => {
                      const v = e.target.value
                      setPrompt(v)
                      setSlashOpen(/^\/[^\s]*$/.test(v))
                    }}
                    onKeyDown={(e) => {
                      if (slashOpen && slashMatches.length > 0) {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault()
                          setSlashIndex((i) => (i + 1) % slashMatches.length)
                          return
                        }
                        if (e.key === 'ArrowUp') {
                          e.preventDefault()
                          setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length)
                          return
                        }
                        if (e.key === 'Tab') {
                          e.preventDefault()
                          applySlash(slashMatches[Math.min(slashIndex, slashMatches.length - 1)]!)
                          return
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          setSlashOpen(false)
                          return
                        }
                      }
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault()
                        if (isWorking) return
                        void send()
                      }
                      if (e.key === 'Escape' && isWorking) {
                        e.preventDefault()
                        void cancel()
                      }
                    }}
                  />
                  <div className="composer-toolbar">
                    <button
                      type="button"
                      className={`pill pill-btn ${active.runtime?.autoResume ? 'on' : ''}`}
                      title="Toggle auto-resume after 5-hour limit"
                      onClick={() => void toggleAutoResume(active.session)}
                    >
                      <AutoResumeIcon active={!!active.runtime?.autoResume} />
                      {active.runtime?.autoResume ? 'Auto-resume on' : 'Auto-resume off'}
                    </button>

                    <select
                      className="pill-select"
                      title="Model (restored from session transcript)"
                      value={active.runtime?.model ?? ''}
                      onChange={(e) => void changeModel(active.session.sessionId, e.target.value)}
                    >
                      {modelOptions.map((m) => (
                        <option key={m.value || 'default'} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>

                    <select
                      className="pill-select"
                      title="Permission mode (restored from session transcript)"
                      value={active.runtime?.permissionMode || 'acceptEdits'}
                      onChange={(e) => void changeMode(active.session.sessionId, e.target.value)}
                    >
                      {MODES.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>

                    <div className="spacer" />
                    {isWorking ? (
                      <button
                        className="send-btn stop-btn"
                        onClick={() => void cancel()}
                        title="Stop (Esc)"
                      >
                        <IconStop />
                      </button>
                    ) : (
                      <button
                        className="send-btn"
                        disabled={busy || !prompt.trim() || active.runtime?.status === 'paused_limit'}
                        onClick={() => void send()}
                        title="Send"
                      >
                        <IconSend />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="empty">
            <h2>Claude Code Manager</h2>
            <p>
              Select a session from Recents or start a new one. Everything runs through your local
              Claude Code CLI — no cloud API calls from this app.
            </p>
            {!claudePath ? (
              <p style={{ marginTop: 12, color: 'var(--red)' }}>
                Claude Code executable was not found on PATH.
              </p>
            ) : null}
          </div>
        )}
      </main>

      {showNew ? (
        <div className="modal-backdrop" onClick={() => setShowNew(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>New session</h3>
            <label style={{ fontSize: 12, color: 'var(--text-dim)' }}>Working directory</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                style={{ flex: 1 }}
                value={newCwd}
                onChange={(e) => setNewCwd(e.target.value)}
                placeholder="C:\Projects\my-app"
              />
              <button
                className="icon-btn"
                title="Browse"
                onClick={() =>
                  void window.api.pickFolder().then((p) => {
                    if (p) setNewCwd(p)
                  })
                }
              >
                <IconFolder />
              </button>
            </div>
            <label style={{ fontSize: 12, color: 'var(--text-dim)' }}>First prompt (optional)</label>
            <input
              value={newPrompt}
              onChange={(e) => setNewPrompt(e.target.value)}
              placeholder="What should Claude work on?"
            />
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: 12, color: 'var(--text-dim)' }}>Model</label>
                <select value={newModel} onChange={(e) => setNewModel(e.target.value)} style={{ width: '100%' }}>
                  {MODELS.map((m) => (
                    <option key={m.value || 'default'} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: 12, color: 'var(--text-dim)' }}>Mode</label>
                <select value={newMode} onChange={(e) => setNewMode(e.target.value)} style={{ width: '100%' }}>
                  {MODES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="modal-actions">
              <button onClick={() => setShowNew(false)}>Cancel</button>
              <button className="primary" onClick={() => void createSession()}>
                Start
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function folderName(cwd: string): string {
  if (!cwd) return '—'
  const parts = cwd.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || cwd
}

function formatPlan(plan: string): string {
  if (!plan) return ''
  return plan.charAt(0).toUpperCase() + plan.slice(1)
}

function usageTone(pct: number): 'ok' | 'warn' | 'crit' {
  if (pct >= 90) return 'crit'
  if (pct >= 70) return 'warn'
  return 'ok'
}

function formatReset(resetsAt: string | null): string {
  if (!resetsAt) return ''
  const t = Date.parse(resetsAt)
  if (Number.isNaN(t)) return ''
  const ms = t - Date.now()
  if (ms <= 0) return 'soon'
  const mins = Math.round(ms / 60_000)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  const rem = mins % 60
  if (hours < 48) return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`
  return new Date(t).toLocaleString(undefined, {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function UsageRow({ label, window }: { label: string; window: ClaudeUsageWindow }) {
  const pct = Math.round(window.utilization)
  const tone = usageTone(pct)
  const reset = formatReset(window.resetsAt)
  return (
    <div className="usage-row" title={reset ? `Resets in ${reset}` : undefined}>
      <span className="usage-label">{label}</span>
      <div className="usage-bar" aria-hidden>
        <i className={`tone-${tone}`} style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />
      </div>
      <span className={`usage-pct tone-${tone}`}>{pct}%</span>
      {reset ? <span className="usage-reset">{reset}</span> : null}
    </div>
  )
}
