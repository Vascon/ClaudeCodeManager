import { contextBridge, ipcRenderer } from 'electron'
import type {
  Api,
  ClaudeSessionInfo,
  NewSessionRequest,
  PromptDecision,
  SendPromptRequest,
  SessionEvent
} from '../shared/types'

const api: Api = {
  listSessions: () => ipcRenderer.invoke('list-sessions'),
  getTranscript: (sessionId, transcriptPath) =>
    ipcRenderer.invoke('get-transcript', sessionId, transcriptPath),
  openSession: (session, autoResume) => ipcRenderer.invoke('open-session', session, autoResume),
  closeSession: (sessionId) => ipcRenderer.invoke('close-session', sessionId),
  sendPrompt: (req: SendPromptRequest) => ipcRenderer.invoke('send-prompt', req),
  respondToPrompt: (sessionId, decision) => ipcRenderer.invoke('respond-to-prompt', sessionId, decision),
  cancelTurn: (sessionId) => ipcRenderer.invoke('cancel-turn', sessionId),
  newSession: (req: NewSessionRequest) => ipcRenderer.invoke('new-session', req),
  deleteSession: (session) => ipcRenderer.invoke('delete-session', session),
  setAutoResume: (sessionId, enabled) => ipcRenderer.invoke('set-auto-resume', sessionId, enabled),
  setModel: (sessionId, model) => ipcRenderer.invoke('set-model', sessionId, model),
  setPermissionMode: (sessionId, mode) => ipcRenderer.invoke('set-permission-mode', sessionId, mode),
  setFastMode: (sessionId, enabled) => ipcRenderer.invoke('set-fast-mode', sessionId, enabled),
  getRuntime: (sessionId) => ipcRenderer.invoke('get-runtime', sessionId),
  findClaude: () => ipcRenderer.invoke('find-claude'),
  getAuthStatus: () => ipcRenderer.invoke('get-auth-status'),
  startClaudeLogin: () => ipcRenderer.invoke('start-claude-login'),
  getUsage: (force) => ipcRenderer.invoke('get-usage', force),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  listSlashCommands: (cwd) => ipcRenderer.invoke('list-slash-commands', cwd),
  getResumeSettings: () => ipcRenderer.invoke('get-resume-settings'),
  setResumeSettings: (patch) => ipcRenderer.invoke('set-resume-settings', patch),
  onSessionEvent: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: SessionEvent) => cb(payload)
    ipcRenderer.on('session-event', listener)
    return () => ipcRenderer.removeListener('session-event', listener)
  }
}

contextBridge.exposeInMainWorld('api', api)

declare global {
  interface Window {
    api: Api
  }
}

// Keep type import used
export type { ClaudeSessionInfo }
