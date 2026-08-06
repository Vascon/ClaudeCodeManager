import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChatMessage,
  ClaudeAuthStatus,
  ClaudeSessionInfo,
  ClaudeUsageSnapshot,
  ClaudeUsageWindow,
  PendingUserPrompt,
  PromptDecision,
  SessionEvent,
  SessionRuntimeState,
  ToolCallDetail
} from '../../shared/types'
import { filterSlashCommands, type SlashCommand } from '../../shared/slashCommands'
import {
  MORE_MODELS,
  PERMISSION_MODES as MODES,
  PRIMARY_MODELS,
  modelPillLabel,
  type ModelOption
} from '../../shared/models'
import { transcriptHasSessionLimit } from '../../shared/sessionLimit'
import { BUFFER_MIN_MS, looksLikeFiveHourFallback } from '../../shared/limitResume'
import {
  DEFAULT_RESUME_SETTINGS,
  MAX_PREPARE_THRESHOLD,
  MIN_PREPARE_THRESHOLD,
  type ResumeSettings
} from '../../shared/resumeStrategy'
import {
  AutoResumeIcon,
  IconChevron,
  IconPlus,
  IconRefresh,
  IconSend,
  IconStop,
  IconFolder,
  IconSpark
} from './icons'
import {
  ChatSkeleton,
  FooterStatusSkeleton,
  MainEmptySkeleton,
  SessionListSkeleton,
  UsagePanelSkeleton
} from './Skeleton'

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
  const [authStatus, setAuthStatus] = useState<ClaudeAuthStatus | null>(null)
  const [authBusy, setAuthBusy] = useState(false)
  /** Set when a turn actually failed on auth, even if `auth status` claims otherwise. */
  const [authFailure, setAuthFailure] = useState<string | null>(null)
  const [usage, setUsage] = useState<ClaudeUsageSnapshot | null>(null)
  const [sessionsLoading, setSessionsLoading] = useState(true)
  const [usageLoading, setUsageLoading] = useState(true)
  const [usageRefreshing, setUsageRefreshing] = useState(false)
  const [cliLoading, setCliLoading] = useState(true)
  const [tabLoading, setTabLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [showNew, setShowNew] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [resumeSettings, setResumeSettings] = useState<ResumeSettings>(DEFAULT_RESUME_SETTINGS)
  const [newCwd, setNewCwd] = useState('')
  const [newModel, setNewModel] = useState('')
  const [newMode, setNewMode] = useState('acceptEdits')
  const [extraSlash, setExtraSlash] = useState<SlashCommand[]>([])
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashOpen, setSlashOpen] = useState(false)
  const [composerHeight, setComposerHeight] = useState(72)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; session: ClaudeSessionInfo } | null>(
    null
  )
  const chatRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const dragRef = useRef<{ startY: number; startH: number } | null>(null)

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
      if (prev[sessionId]) {
        return { ...prev, [sessionId]: { ...prev[sessionId]!, runtime } }
      }
      // Runtime may arrive under the real id before the tab key is remapped
      const match = Object.entries(prev).find(
        ([, tab]) =>
          tab.session.sessionId === sessionId || tab.runtime?.sessionId === sessionId
      )
      if (!match) return prev
      const [key, tab] = match
      return { ...prev, [key]: { ...tab, runtime } }
    })
  }, [])

  const refreshSessions = useCallback(async () => {
    try {
      const list = await window.api.listSessions()
      setSessions(list)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSessionsLoading(false)
    }
  }, [])

  const refreshUsage = useCallback(async (force = false) => {
    if (force) setUsageRefreshing(true)
    try {
      const snap = await window.api.getUsage(force)
      setUsage(snap)
    } catch {
      // Keep last successful snapshot — blanking the sidebar on transient errors
      // made limits look like they "disappeared".
    } finally {
      setUsageLoading(false)
      setUsageRefreshing(false)
    }
  }, [])

  const refreshAuth = useCallback(async () => {
    try {
      const status = await window.api.getAuthStatus()
      setAuthStatus(status)
    } catch {
      setAuthStatus({
        loggedIn: false,
        authMethod: null,
        apiProvider: null,
        credentialsEmpty: false,
        message: 'Could not read Claude Code auth status'
      })
    }
  }, [])

  const loginClaude = useCallback(async () => {
    setAuthBusy(true)
    try {
      const result = await window.api.startClaudeLogin()
      if (!result.ok) setError(result.message)
      else setError(null)
      // Give the user time to finish browser login, then re-check a few times.
      for (const delay of [4000, 10000, 20000]) {
        await new Promise((r) => setTimeout(r, delay))
        await refreshAuth()
        await refreshUsage(true)
        const status = await window.api.getAuthStatus()
        if (status.loggedIn) {
          setError(null)
          // A failed turn re-arms this if the new credentials still don't work.
          setAuthFailure(null)
          break
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setAuthBusy(false)
    }
  }, [refreshAuth, refreshUsage])

  useEffect(() => {
    // Progressive boot: paint shell first, then fill sessions → CLI → usage.
    void refreshSessions()
    void window.api
      .findClaude()
      .then(setClaudePath)
      .catch(() => setClaudePath(null))
      .finally(() => setCliLoading(false))
    void refreshAuth()
    void window.api.getResumeSettings().then(setResumeSettings).catch(() => {})
    const usageKickoff = window.setTimeout(() => void refreshUsage(), 40)
    const sessionsTimer = setInterval(() => void refreshSessions(), 8000)
    const usageTimer = setInterval(() => void refreshUsage(), 120_000)
    const authTimer = setInterval(() => void refreshAuth(), 60_000)
    const onFocus = () => {
      void refreshUsage()
      void refreshAuth()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearTimeout(usageKickoff)
      clearInterval(sessionsTimer)
      clearInterval(usageTimer)
      clearInterval(authTimer)
      window.removeEventListener('focus', onFocus)
    }
  }, [refreshSessions, refreshUsage, refreshAuth])

  useEffect(() => {
    return window.api.onSessionEvent((event: SessionEvent) => {
      if (event.type === 'sessions-changed') {
        void refreshSessions()
        return
      }
      if (event.type === 'session-remapped') {
        setTabs((prev) => {
          const fromTab = prev[event.from]
          if (!fromTab) return prev
          const { [event.from]: _removed, ...rest } = prev
          const mergedMessages = [...fromTab.messages]
          const toTab = prev[event.to]
          if (toTab) {
            for (const m of toTab.messages) {
              if (!mergedMessages.some((x) => x.id === m.id)) mergedMessages.push(m)
            }
          }
          return {
            ...rest,
            [event.to]: {
              ...fromTab,
              session: { ...fromTab.session, sessionId: event.to },
              messages: mergedMessages,
              runtime: event.state
            }
          }
        })
        setSessions((prev) => {
          const from = prev.find((s) => s.sessionId === event.from)
          if (!from) return prev
          return [
            { ...from, sessionId: event.to },
            ...prev.filter((s) => s.sessionId !== event.from && s.sessionId !== event.to)
          ]
        })
        setActiveId((cur) => (cur === event.from ? event.to : cur))
        return
      }
      if (event.type === 'runtime') {
        patchRuntime(event.state.sessionId, event.state)
        if (event.state.status === 'paused_limit') {
          void refreshUsage(true)
        }
        return
      }
      if (event.type === 'auth-failed') {
        setAuthFailure(event.message)
        void refreshAuth()
        return
      }
      if (event.type === 'auth-ok') {
        setAuthFailure(null)
        return
      }
      if (event.type === 'message' || event.type === 'tool') {
        setTabs((prev) => {
          let key = event.sessionId
          let tab = prev[key]
          if (!tab && activeId && prev[activeId]) {
            key = activeId
            tab = prev[activeId]
          }
          if (!tab) {
            const match = Object.entries(prev).find(
              ([, t]) =>
                t.session.sessionId === event.sessionId ||
                t.runtime?.sessionId === event.sessionId
            )
            if (match) {
              key = match[0]
              tab = match[1]
            }
          }
          if (!tab) return prev
          const exists = tab.messages.some((m) => m.id === event.message.id)
          if (exists) return prev
          return {
            ...prev,
            [key]: {
              ...tab,
              messages: [...tab.messages, event.message]
            }
          }
        })
        return
      }
      if (event.type === 'tool-result') {
        // Fill in the output on the row that ran the tool.
        setTabs((prev) => {
          const entry = Object.entries(prev).find(
            ([key, t]) =>
              key === event.sessionId ||
              t.session.sessionId === event.sessionId ||
              t.runtime?.sessionId === event.sessionId
          )
          if (!entry) return prev
          const [key, tab] = entry
          let changed = false
          const messages = tab.messages.map((m) => {
            if (m.tool?.toolUseId !== event.toolUseId || m.tool.output !== undefined) return m
            changed = true
            return {
              ...m,
              tool: { ...m.tool, output: event.output, outputIsError: event.isError }
            }
          })
          if (!changed) return prev
          return { ...prev, [key]: { ...tab, messages } }
        })
      }
    })
  }, [refreshSessions, patchRuntime, refreshUsage, refreshAuth, activeId])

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

    // Show the tab shell immediately; fill messages/runtime as they arrive.
    const placeholder: OpenTab = { session, messages: [], runtime: null }
    setTabs((prev) => ({ ...prev, [session.sessionId]: prev[session.sessionId] ?? placeholder }))

    const runtimePromise = window.api.openSession(session, false)
    const messagesPromise = window.api.getTranscript(session.sessionId, session.transcriptPath)

    const runtime = await runtimePromise
    setTabs((prev) => {
      const cur = prev[session.sessionId] ?? placeholder
      return { ...prev, [session.sessionId]: { ...cur, runtime } }
    })

    const messages = await messagesPromise
    const tab: OpenTab = { session, messages, runtime }
    setTabs((prev) => ({ ...prev, [session.sessionId]: tab }))
    return tab
  }

  const openSession = async (session: ClaudeSessionInfo) => {
    setError(null)
    setActiveId(session.sessionId)
    stickToBottom.current = true
    const alreadyOpen = Boolean(tabs[session.sessionId])
    if (!alreadyOpen) setTabLoading(true)
    setBusy(true)
    try {
      await ensureTab(session)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setTabLoading(false)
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

  const patchSettings = async (patch: Partial<ResumeSettings>) => {
    // Optimistic so the toggle feels instant; the main process returns the clamped truth.
    setResumeSettings((prev) => ({ ...prev, ...patch }))
    try {
      setResumeSettings(await window.api.setResumeSettings(patch))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      void window.api.getResumeSettings().then(setResumeSettings).catch(() => {})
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

  const changeFastMode = async (sessionId: string, enabled: boolean) => {
    try {
      const state = await window.api.setFastMode(sessionId, enabled)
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
    // Name the tab from the first user message
    if (active.session.title === 'New session' && activeId) {
      setTabs((prev) => {
        const tab = prev[activeId]
        if (!tab || tab.session.title !== 'New session') return prev
        return {
          ...prev,
          [activeId]: {
            ...tab,
            session: { ...tab.session, title: text.slice(0, 60) }
          }
        }
      })
    }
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
      // Create an idle tab only — Claude spawns on the first composer send.
      const state = await window.api.newSession({
        cwd: newCwd.trim(),
        permissionMode: newMode,
        model: newModel || undefined
      })
      const info: ClaudeSessionInfo = {
        sessionId: state.sessionId,
        title: 'New session',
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
          messages: [],
          runtime
        }
      }))
      setSessions((prev) => [info, ...prev.filter((s) => s.sessionId !== state.sessionId)])
      setActiveId(state.sessionId)
      void refreshSessions()
      requestAnimationFrame(() => textareaRef.current?.focus())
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
    if (r.status === 'waiting') return r.thinkingLabel || 'waiting for your choice…'
    if (r.thinkingLabel) return r.thinkingLabel
    if (r.status === 'running') return 'working…'
    if (r.status === 'resuming') return 'resuming…'
    return null
  }, [active?.runtime])

  const isWaiting = active?.runtime?.status === 'waiting'
  const pendingPrompt = active?.runtime?.pendingPrompt ?? null
  const isWorking =
    active?.runtime?.status === 'running' ||
    active?.runtime?.status === 'resuming' ||
    isWaiting

  const showLimitPause = useMemo(() => {
    if (!active?.runtime) return false
    if (active.runtime.status === 'paused_limit') return true
    return transcriptHasSessionLimit(active.messages)
  }, [active?.runtime, active?.messages])

  const limitResumeAt = useMemo(() => {
    const runtimeAt = active?.runtime?.resumeAt ?? null
    const usageAt = showLimitPause ? usage?.fiveHour?.resetsAt ?? null : null
    if (runtimeAt && usageAt) {
      const r = Date.parse(runtimeAt)
      const u = Date.parse(usageAt)
      if (
        !Number.isNaN(r) &&
        !Number.isNaN(u) &&
        looksLikeFiveHourFallback(r, nowMs) &&
        u + BUFFER_MIN_MS < r - 60_000
      ) {
        // Sidebar knows the real OAuth reset — don't show the coarse 5h fallback.
        return new Date(u + BUFFER_MIN_MS).toISOString()
      }
    }
    return runtimeAt ?? usageAt
  }, [active?.runtime?.resumeAt, showLimitPause, usage?.fiveHour?.resetsAt, nowMs])

  // If chat already ends on a session-limit message, ensure the main process
  // arms the pause timer (reopen / toggle auto-resume / missing runtime).
  useEffect(() => {
    if (!activeId || !active?.runtime) return
    if (active.runtime.status === 'paused_limit' && active.runtime.resumeAt) return
    if (!transcriptHasSessionLimit(active.messages)) return
    let cancelled = false
    // setAutoResume with current flag re-triggers armLimitPauseFromTranscript
    void window.api.setAutoResume(activeId, Boolean(active.runtime.autoResume)).then((state) => {
      if (!cancelled) patchRuntime(activeId, state)
    })
    return () => {
      cancelled = true
    }
  }, [
    activeId,
    active?.runtime?.autoResume,
    active?.runtime?.status,
    active?.runtime?.resumeAt,
    active?.messages,
    patchRuntime
  ])

  useEffect(() => {
    const paused = Object.values(tabs).some((t) => t.runtime?.status === 'paused_limit')
    if (!paused && !showLimitPause) return
    const id = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [tabs, showLimitPause])

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return
      const delta = dragRef.current.startY - e.clientY
      const next = Math.min(420, Math.max(56, dragRef.current.startH + delta))
      setComposerHeight(next)
    }
    const onUp = () => {
      dragRef.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  useEffect(() => {
    if (!ctxMenu) return
    const close = () => setCtxMenu(null)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('click', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [ctxMenu])

  const deleteSession = async (session: ClaudeSessionInfo) => {
    const ok = window.confirm(
      `Delete session "${session.title}"?\n\nThis removes the chat transcript from Claude Code and cannot be undone.`
    )
    if (!ok) return
    setError(null)
    try {
      await window.api.deleteSession(session)
      setTabs((prev) => {
        const { [session.sessionId]: _removed, ...rest } = prev
        return rest
      })
      setSessions((prev) => prev.filter((s) => s.sessionId !== session.sessionId))
      if (activeId === session.sessionId) setActiveId(null)
      void refreshSessions()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const respondToPrompt = async (decision: PromptDecision) => {
    if (!activeId) return
    setBusy(true)
    setError(null)
    try {
      const state = await window.api.respondToPrompt(activeId, decision)
      if (state) patchRuntime(activeId, state)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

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
            <button className="action-item" onClick={() => setShowSettings(true)}>
              <IconSpark />
              Limit &amp; cost settings
            </button>
          </div>

          <div className="recents-header">
            <span>Recents</span>
            <span>{sessionsLoading ? '…' : sessions.length}</span>
          </div>
        </div>

        {sessionsLoading ? (
          <SessionListSkeleton />
        ) : (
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
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    setCtxMenu({ x: e.clientX, y: e.clientY, session: s })
                  }}
                  title={s.cwd}
                >
                  <div className="session-title">
                    {s.activePid ? <span className="dot-live" /> : null}
                    {s.title}
                  </div>
                  <div className="session-meta">
                    <span>{folderName(s.cwd)}</span>
                    {s.gitBranch ? <span>· {s.gitBranch}</span> : null}
                    {paused ? (
                      <span className="session-paused-tag">
                        · paused
                        {tab?.runtime?.resumeAt
                          ? ` ${formatCountdown(tab.runtime.resumeAt, nowMs)}`
                          : ''}
                      </span>
                    ) : null}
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
        )}

        <div className="sidebar-footer">
          <div className="sidebar-footer-brand">
            <div className="avatar">CC</div>
            <div style={{ minWidth: 0 }}>
              <div style={{ color: 'var(--text)' }}>Claude Code Manager</div>
              {cliLoading ? (
                <FooterStatusSkeleton />
              ) : (
                <div className="sidebar-footer-status">
                  {!claudePath
                    ? 'Claude CLI not found'
                    : authFailure
                      ? 'CLI session expired'
                      : authStatus && !authStatus.loggedIn
                        ? 'CLI found · not logged in'
                        : 'CLI connected'}
                  {!authFailure && authStatus?.loggedIn && usage?.subscriptionType ? (
                    <span className="sidebar-footer-plan"> · {formatPlan(usage.subscriptionType)}</span>
                  ) : null}
                </div>
              )}
            </div>
          </div>
          {claudePath && (authFailure || (authStatus && !authStatus.loggedIn)) ? (
            <div
              className={`usage-panel usage-panel-empty usage-panel-auth ${
                authFailure ? 'usage-panel-auth-expired' : ''
              }`}
            >
              <span>
                {authFailure
                  ? 'Claude Code CLI session expired — sign in again to continue'
                  : authStatus?.credentialsEmpty
                    ? 'CLI OAuth tokens missing (desktop Claude login does not count)'
                    : 'Sign in to Claude Code CLI to run sessions'}
              </span>
              <button
                type="button"
                className="usage-retry-btn"
                title="Open Claude Code CLI login"
                disabled={authBusy}
                onClick={() => void loginClaude()}
              >
                {authBusy ? 'Waiting for login…' : authFailure ? 'Re-login' : 'Login'}
              </button>
            </div>
          ) : usageLoading ? (
            <UsagePanelSkeleton />
          ) : usage?.available || (usage?.stale && usage.fiveHour) ? (
            <div className="usage-panel" title="Claude Code plan usage">
              {usage.stale ? (
                <div className="usage-panel-stale" title="Last known values — refresh failed">
                  stale
                </div>
              ) : null}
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
            <div className="usage-panel usage-panel-empty usage-panel-auth">
              <span>Sign in via Claude Code CLI to see limits</span>
              <button
                type="button"
                className="usage-retry-btn"
                disabled={authBusy}
                onClick={() => void loginClaude()}
              >
                {authBusy ? 'Waiting…' : 'Login'}
              </button>
            </div>
          ) : usage && usage.reason === 'fetch_failed' ? (
            <div className="usage-panel usage-panel-empty usage-panel-unavailable">
              <span>Usage temporarily unavailable</span>
              <button
                type="button"
                className="usage-retry-btn"
                title="Retry fetching usage limits"
                disabled={usageRefreshing}
                onClick={() => void refreshUsage(true)}
              >
                <IconRefresh />
                {usageRefreshing ? 'Retrying…' : 'Retry'}
              </button>
            </div>
          ) : null}
        </div>
      </aside>

      <main className="main">
        {claudePath && (authFailure || (authStatus && !authStatus.loggedIn)) ? (
          <div className="banner error auth-banner">
            <div>
              <strong>
                {authFailure
                  ? 'Claude Code CLI session expired.'
                  : 'Claude Code CLI is not logged in.'}
              </strong>{' '}
              {authFailure ||
                authStatus?.message ||
                'The desktop Claude app uses a separate login and will not fix this.'}
            </div>
            <button
              type="button"
              className="auth-login-btn"
              disabled={authBusy}
              onClick={() => void loginClaude()}
            >
              {authBusy
                ? 'Waiting for login…'
                : authFailure
                  ? 'Re-login with Claude Code CLI'
                  : 'Login with Claude Code CLI'}
            </button>
          </div>
        ) : null}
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

            {showLimitPause ? (
              <LimitPauseBanner
                resumeAt={limitResumeAt}
                autoResume={!!active.runtime?.autoResume}
                nowMs={nowMs}
                onEnableAutoResume={() => void toggleAutoResume(active.session)}
              />
            ) : null}

            {error ? <div className="banner error">{error}</div> : null}
            {active.runtime?.lastError ? (
              <div className="banner error">{active.runtime.lastError}</div>
            ) : null}

            <div className="chat" ref={chatRef} onScroll={onChatScroll}>
              <div className="chat-inner">
                {tabLoading && active.messages.length === 0 ? (
                  <ChatSkeleton />
                ) : active.messages.length === 0 ? (
                  <div className="empty">
                    <h2>Ready when you are</h2>
                    <p>
                      Type your first message below and press Send to start Claude Code in{' '}
                      <strong>{folderName(active.session.cwd)}</strong>.
                    </p>
                  </div>
                ) : (
                  active.messages.map((m) =>
                    m.tool ? (
                      <ToolCallRow key={m.id} tool={m.tool} />
                    ) : (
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
                        <div className={`msg-body ${m.role === 'tool' ? 'tool-block' : ''}`}>
                          {m.text}
                        </div>
                      </div>
                    )
                  )
                )}
              </div>
            </div>

            <div className="status-row">
              {showLimitPause ? (
                <>
                  <span className="status-pause-dot" />
                  <span style={{ color: 'var(--accent)' }}>
                    Work paused
                    {limitResumeAt
                      ? ` · resumes in ${formatCountdown(limitResumeAt, nowMs)} (${new Date(
                          limitResumeAt
                        ).toLocaleString()})`
                      : ''}
                  </span>
                </>
              ) : statusLabel ? (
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
                {pendingPrompt ? (
                  <PromptCard
                    prompt={pendingPrompt}
                    busy={busy}
                    onRespond={(d) => void respondToPrompt(d)}
                  />
                ) : null}
                <div className="composer">
                  <button
                    type="button"
                    className="composer-resize"
                    title="Drag to resize"
                    aria-label="Resize prompt"
                    onMouseDown={(e) => {
                      e.preventDefault()
                      dragRef.current = { startY: e.clientY, startH: composerHeight }
                    }}
                  />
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
                    placeholder={
                      isWaiting
                        ? 'Answer using the options above…'
                        : 'Message Claude…  type / for commands'
                    }
                    rows={2}
                    style={{ height: composerHeight }}
                    disabled={
                      active.runtime?.status === 'paused_limit' || isWaiting || showLimitPause
                    }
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

                    <ModelPicker
                      value={
                        (active.runtime?.model &&
                        !active.runtime.model.toLowerCase().includes('synthetic')
                          ? active.runtime.model
                          : '') || ''
                      }
                      fastMode={!!active.runtime?.fastMode}
                      onChange={(v) => void changeModel(active.session.sessionId, v)}
                      onFastModeChange={(v) => void changeFastMode(active.session.sessionId, v)}
                    />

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
                        disabled={
                          busy ||
                          !prompt.trim() ||
                          active.runtime?.status === 'paused_limit' ||
                          showLimitPause
                        }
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
        ) : sessionsLoading ? (
          <MainEmptySkeleton />
        ) : (
          <div className="empty">
            <h2>Claude Code Manager</h2>
            <p>
              Select a session from Recents or start a new one. Everything runs through your local
              Claude Code CLI — no cloud API calls from this app.
            </p>
            {!cliLoading && !claudePath ? (
              <p style={{ marginTop: 12, color: 'var(--red)' }}>
                Claude Code executable was not found on PATH.
              </p>
            ) : null}
          </div>
        )}
      </main>

      {ctxMenu ? (
        <div
          className="context-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className="context-menu-item danger"
            onClick={() => {
              const session = ctxMenu.session
              setCtxMenu(null)
              void deleteSession(session)
            }}
          >
            Delete session
          </button>
        </div>
      ) : null}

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
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: 12, color: 'var(--text-dim)' }}>Model</label>
                <select value={newModel} onChange={(e) => setNewModel(e.target.value)} style={{ width: '100%' }}>
                  {PRIMARY_MODELS.map((m) => (
                    <option key={m.value || 'default'} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                  <optgroup label="More models">
                    {MORE_MODELS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </optgroup>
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

      {showSettings ? (
        <div className="modal-backdrop" onClick={() => setShowSettings(false)}>
          <div
            className="modal"
            onClick={(e) => e.stopPropagation()}
            style={{ width: 'min(600px, calc(100% - 32px))', maxHeight: '86vh', overflowY: 'auto' }}
          >
            <h3>Limit &amp; cost settings</h3>
            <p style={{ fontSize: 12, color: 'var(--text-dim)', margin: '0 0 4px' }}>
              Resuming after the 5-hour limit re-sends the whole transcript with an expired prompt
              cache, so it is billed at write price instead of being read back at 0.1×. These
              strategies run <strong>before</strong> the limit lands, while the cache is still warm.
            </p>

            <label className="setting-row">
              <input
                type="checkbox"
                checked={resumeSettings.autoCompact}
                onChange={(e) => void patchSettings({ autoCompact: e.target.checked })}
              />
              <span>
                <strong>Compact before the limit</strong>
                <span className="setting-hint">
                  Runs /compact on the live session at the threshold. The context shrinks, so the
                  resume — and every turn after it — reloads far less.
                </span>
              </span>
            </label>

            <label className="setting-row">
              <input
                type="checkbox"
                checked={resumeSettings.handoffResume}
                onChange={(e) => void patchSettings({ handoffResume: e.target.checked })}
              />
              <span>
                <strong>Handoff note + fresh session</strong>
                <span className="setting-hint">
                  Captures a note on where the work stands, then resumes into a new session from
                  that note instead of reloading the old transcript. Cheapest resume, but the
                  previous conversation is not carried over.
                </span>
              </span>
            </label>

            <label className="setting-row">
              <input
                type="checkbox"
                checked={resumeSettings.skipWhenComplete}
                onChange={(e) => void patchSettings({ skipWhenComplete: e.target.checked })}
              />
              <span>
                <strong>Don&apos;t auto-resume finished work</strong>
                <span className="setting-hint">
                  Reads the transcript tail and skips the resume when the task already looks done.
                  Anything ambiguous still resumes.
                </span>
              </span>
            </label>

            <div style={{ opacity: resumeSettings.autoCompact || resumeSettings.handoffResume ? 1 : 0.5 }}>
              <label style={{ fontSize: 12, color: 'var(--text-dim)' }}>
                Prepare at {resumeSettings.prepareThreshold}% of the 5-hour window
              </label>
              <input
                type="range"
                min={MIN_PREPARE_THRESHOLD}
                max={MAX_PREPARE_THRESHOLD}
                value={resumeSettings.prepareThreshold}
                disabled={!resumeSettings.autoCompact && !resumeSettings.handoffResume}
                onChange={(e) => void patchSettings({ prepareThreshold: Number(e.target.value) })}
                style={{ width: '100%' }}
              />
              <span className="setting-hint">
                Earlier is safer (preparation itself costs a turn and needs quota left); later keeps
                more of the conversation intact.
              </span>
            </div>

            <div className="modal-actions">
              <button className="primary" onClick={() => setShowSettings(false)}>
                Done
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

function formatCountdown(resumeAt: string | null | undefined, nowMs: number): string {
  if (!resumeAt) return 'soon'
  const t = Date.parse(resumeAt)
  if (Number.isNaN(t)) return 'soon'
  const ms = t - nowMs
  if (ms <= 0) return 'now'
  const totalSec = Math.ceil(ms / 1000)
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`
  return `${s}s`
}

function LimitPauseBanner({
  resumeAt,
  autoResume,
  nowMs,
  onEnableAutoResume
}: {
  resumeAt: string | null
  autoResume: boolean
  nowMs: number
  onEnableAutoResume: () => void
}) {
  const when = resumeAt ? new Date(resumeAt) : null
  const remaining = formatCountdown(resumeAt, nowMs)
  const ready = remaining === 'now'

  return (
    <div className={`limit-pause-banner ${ready ? 'ready' : ''}`}>
      <div className="limit-pause-title">
        {ready ? 'Limit reset — ready to continue' : 'Work paused — 5-hour usage limit reached'}
      </div>
      <div className="limit-pause-body">
        {when ? (
          <>
            <div>
              Resume at <strong>{when.toLocaleString()}</strong>
            </div>
            <div className="limit-pause-countdown">
              {ready ? 'Starting soon…' : <>Time left: <strong>{remaining}</strong></>}
            </div>
          </>
        ) : (
          <div>Waiting for the usage limit to reset.</div>
        )}
        <div className="limit-pause-hint">
          {autoResume
            ? 'Auto-resume is ON — this session will continue automatically when the timer ends.'
            : 'Auto-resume is OFF — enable the hourglass to continue automatically after the reset.'}
        </div>
      </div>
      {!autoResume ? (
        <button type="button" className="limit-pause-cta" onClick={onEnableAutoResume}>
          Enable auto-resume
        </button>
      ) : null}
    </div>
  )
}

function ModelPicker({
  value,
  fastMode,
  onChange,
  onFastModeChange
}: {
  value: string
  fastMode: boolean
  onChange: (value: string) => void
  onFastModeChange: (enabled: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(false)
        setMoreOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        setMoreOpen(false)
      }
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const current = value || ''
  const select = (v: string) => {
    onChange(v)
    setOpen(false)
    setMoreOpen(false)
  }

  const isSelected = (opt: ModelOption) => (opt.value || '') === current

  return (
    <div className="model-picker" ref={rootRef}>
      <button
        type="button"
        className={`pill pill-btn model-pill ${open ? 'open' : ''}`}
        title="Model"
        onClick={() => {
          setOpen((o) => !o)
          setMoreOpen(false)
        }}
      >
        {fastMode ? <span className="fast-bolt" aria-hidden>↯</span> : null}
        {modelPillLabel(current)}
        <span className="model-caret" aria-hidden>
          ▾
        </span>
      </button>
      {open ? (
        <div className="model-menu" role="menu">
          <div className="model-menu-section-label">Models</div>
          {PRIMARY_MODELS.map((opt) => (
            <button
              key={opt.value || 'default'}
              type="button"
              className={`model-menu-item ${isSelected(opt) ? 'selected' : ''}`}
              onClick={() => select(opt.value)}
            >
              <span className="model-menu-main">
                <span className="model-menu-label">{opt.label}</span>
                {opt.badge ? <span className="model-badge">{opt.badge}</span> : null}
              </span>
              <span className="model-menu-right">
                {opt.shortcut ? <span className="model-shortcut">{opt.shortcut}</span> : null}
                {isSelected(opt) ? <span className="model-check">✓</span> : null}
              </span>
            </button>
          ))}
          <div className="model-menu-divider" />
          <button
            type="button"
            className={`model-menu-item more-toggle ${moreOpen ? 'open' : ''}`}
            onClick={() => setMoreOpen((v) => !v)}
          >
            <span className="model-menu-label">More models</span>
            <span className="model-menu-right">
              <span className="model-chevron">{moreOpen ? '▾' : '›'}</span>
            </span>
          </button>
          {moreOpen ? (
            <div className="model-more-list">
              {MORE_MODELS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`model-menu-item nested ${isSelected(opt) ? 'selected' : ''}`}
                  onClick={() => select(opt.value)}
                >
                  <span className="model-menu-label">{opt.label}</span>
                  {isSelected(opt) ? <span className="model-check">✓</span> : null}
                </button>
              ))}
            </div>
          ) : null}
          <div className="model-menu-divider" />
          <div className="model-menu-section-label">Fast mode</div>
          <button
            type="button"
            className="model-menu-item fast-row"
            onClick={() => onFastModeChange(!fastMode)}
          >
            <span className="model-menu-label">Enable fast mode</span>
            <span className={`model-toggle ${fastMode ? 'on' : ''}`} aria-hidden>
              <i />
            </span>
          </button>
        </div>
      ) : null}
    </div>
  )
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

function PromptCard({
  prompt,
  busy,
  onRespond
}: {
  prompt: PendingUserPrompt
  busy: boolean
  onRespond: (d: PromptDecision) => void
}) {
  if (prompt.kind === 'permission') {
    return (
      <div className="prompt-card">
        <div className="prompt-card-head">
          <span className="prompt-chip">Permission</span>
          <span className="prompt-tool">{prompt.displayName || prompt.toolName}</span>
        </div>
        {prompt.description || prompt.title ? (
          <div className="prompt-question">{prompt.description || prompt.title}</div>
        ) : (
          <div className="prompt-question">Allow Claude to use {prompt.toolName}?</div>
        )}
        <pre className="prompt-preview">{formatToolInput(prompt.toolName, prompt.input)}</pre>
        <div className="prompt-actions">
          <button
            type="button"
            className="prompt-btn deny"
            disabled={busy}
            onClick={() =>
              onRespond({
                requestId: prompt.requestId,
                behavior: 'deny',
                message: 'User denied this action'
              })
            }
          >
            Deny
          </button>
          <button
            type="button"
            className="prompt-btn allow"
            disabled={busy}
            onClick={() =>
              onRespond({
                requestId: prompt.requestId,
                behavior: 'allow',
                updatedInput: prompt.input
              })
            }
          >
            Allow
          </button>
        </div>
      </div>
    )
  }

  return <AskPromptCard prompt={prompt} busy={busy} onRespond={onRespond} />
}

function AskPromptCard({
  prompt,
  busy,
  onRespond
}: {
  prompt: Extract<PendingUserPrompt, { kind: 'ask_user_question' }>
  busy: boolean
  onRespond: (d: PromptDecision) => void
}) {
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({})
  const [otherDrafts, setOtherDrafts] = useState<Record<string, string>>({})
  const [otherOpen, setOtherOpen] = useState<Record<string, boolean>>({})

  useEffect(() => {
    setAnswers({})
    setOtherDrafts({})
    setOtherOpen({})
  }, [prompt.requestId])

  const questions = prompt.questions
  const singleFast =
    questions.length === 1 && !questions[0]?.multiSelect && (questions[0]?.options.length ?? 0) > 0

  const submit = (next: Record<string, string | string[]>) => {
    onRespond({
      requestId: prompt.requestId,
      behavior: 'allow',
      answers: next
    })
  }

  const allAnswered =
    questions.length > 0 &&
    questions.every((q) => {
      const a = answers[q.question]
      if (Array.isArray(a)) return a.length > 0
      return typeof a === 'string' && a.trim().length > 0
    })

  return (
    <div className="prompt-card">
      <div className="prompt-card-head">
        <span className="prompt-chip">Claude asks</span>
        {prompt.title ? <span className="prompt-tool">{prompt.title}</span> : null}
      </div>
      {questions.length === 0 ? (
        <div className="prompt-question">Claude asked a question, but options were empty.</div>
      ) : (
        questions.map((q) => (
          <div key={q.question} className="prompt-block">
            {q.header ? <div className="prompt-header-label">{q.header}</div> : null}
            <div className="prompt-question">{q.question}</div>
            <div className="prompt-options">
              {q.options.map((opt) => {
                const selected = q.multiSelect
                  ? Array.isArray(answers[q.question]) &&
                    (answers[q.question] as string[]).includes(opt.label)
                  : answers[q.question] === opt.label
                return (
                  <button
                    key={opt.label}
                    type="button"
                    className={`prompt-option ${selected ? 'selected' : ''}`}
                    disabled={busy}
                    onClick={() => {
                      if (q.multiSelect) {
                        setAnswers((prev) => {
                          const cur = Array.isArray(prev[q.question])
                            ? [...(prev[q.question] as string[])]
                            : []
                          const idx = cur.indexOf(opt.label)
                          if (idx >= 0) cur.splice(idx, 1)
                          else cur.push(opt.label)
                          return { ...prev, [q.question]: cur }
                        })
                        return
                      }
                      if (singleFast) {
                        submit({ [q.question]: opt.label })
                        return
                      }
                      setAnswers((prev) => ({ ...prev, [q.question]: opt.label }))
                      setOtherOpen((prev) => ({ ...prev, [q.question]: false }))
                    }}
                  >
                    <span className="prompt-option-label">{opt.label}</span>
                    {opt.description ? (
                      <span className="prompt-option-desc">{opt.description}</span>
                    ) : null}
                  </button>
                )
              })}
              <button
                type="button"
                className={`prompt-option other ${otherOpen[q.question] ? 'selected' : ''}`}
                disabled={busy}
                onClick={() => setOtherOpen((prev) => ({ ...prev, [q.question]: true }))}
              >
                <span className="prompt-option-label">Other…</span>
                <span className="prompt-option-desc">Type a custom answer</span>
              </button>
              {otherOpen[q.question] ? (
                <div className="prompt-other-row">
                  <input
                    value={otherDrafts[q.question] ?? ''}
                    placeholder="Your answer"
                    disabled={busy}
                    onChange={(e) =>
                      setOtherDrafts((prev) => ({ ...prev, [q.question]: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        const text = (otherDrafts[q.question] ?? '').trim()
                        if (!text) return
                        if (singleFast) submit({ [q.question]: text })
                        else setAnswers((prev) => ({ ...prev, [q.question]: text }))
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="prompt-btn allow"
                    disabled={busy || !(otherDrafts[q.question] ?? '').trim()}
                    onClick={() => {
                      const text = (otherDrafts[q.question] ?? '').trim()
                      if (!text) return
                      if (singleFast) submit({ [q.question]: text })
                      else setAnswers((prev) => ({ ...prev, [q.question]: text }))
                    }}
                  >
                    Use
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        ))
      )}
      {!singleFast && questions.length > 0 ? (
        <div className="prompt-actions">
          <button
            type="button"
            className="prompt-btn deny"
            disabled={busy}
            onClick={() =>
              onRespond({
                requestId: prompt.requestId,
                behavior: 'deny',
                message: 'User skipped the question'
              })
            }
          >
            Skip
          </button>
          <button
            type="button"
            className="prompt-btn allow"
            disabled={busy || !allAnswered}
            onClick={() => submit(answers)}
          >
            Confirm
          </button>
        </div>
      ) : null}
    </div>
  )
}

/**
 * One tool call as a collapsed row: the tool name plus what it actually did.
 * Expanding shows the full input and whatever the tool returned.
 */
function ToolCallRow({ tool }: { tool: ToolCallDetail }): React.JSX.Element {
  const hasDetail = Boolean(tool.body.trim() || tool.output?.trim())
  const summary = tool.summary || tool.name

  const header = (
    <>
      <span className="tool-chevron" aria-hidden="true">
        <IconChevron />
      </span>
      <span className="tool-name">{tool.name}</span>
      <span className="tool-summary" title={summary}>
        {summary}
      </span>
      {tool.outputIsError ? <span className="tool-failed">failed</span> : null}
    </>
  )

  if (!hasDetail) {
    return <div className="tool-call tool-call-flat">{header}</div>
  }

  return (
    <details className="tool-call">
      <summary>{header}</summary>
      <div className="tool-detail">
        {tool.body.trim() ? (
          <pre className={`tool-body tool-body-${tool.format}`}>
            {tool.format === 'diff'
              ? tool.body.split('\n').map((line, i) => (
                  <span
                    key={i}
                    className={
                      line.startsWith('+')
                        ? 'diff-add'
                        : line.startsWith('-')
                          ? 'diff-del'
                          : undefined
                    }
                  >
                    {line}
                    {'\n'}
                  </span>
                ))
              : tool.format === 'bash'
                ? tool.body.split('\n').map((line, i) => (
                    <span key={i} className={line.startsWith('#') ? 'bash-comment' : undefined}>
                      {line.startsWith('#') ? line : `$ ${line}`}
                      {'\n'}
                    </span>
                  ))
                : tool.body}
          </pre>
        ) : null}
        {tool.output?.trim() ? (
          <pre className={`tool-output ${tool.outputIsError ? 'tool-output-error' : ''}`}>
            {tool.output}
          </pre>
        ) : null}
      </div>
    </details>
  )
}

function formatToolInput(toolName: string, input: Record<string, unknown>): string {
  if (toolName === 'Bash' && typeof input.command === 'string') {
    const desc = typeof input.description === 'string' ? `# ${input.description}\n` : ''
    return `${desc}$ ${input.command}`
  }
  if (typeof input.file_path === 'string') {
    return String(input.file_path)
  }
  try {
    return JSON.stringify(input, null, 2)
  } catch {
    return String(input)
  }
}
