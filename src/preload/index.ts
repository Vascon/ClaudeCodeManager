import { contextBridge, ipcRenderer } from 'electron'
import type {
  Api,
  ClaudeSessionInfo,
  NewSessionRequest,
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
  cancelTurn: (sessionId) => ipcRenderer.invoke('cancel-turn', sessionId),
  newSession: (req: NewSessionRequest) => ipcRenderer.invoke('new-session', req),
  setAutoResume: (sessionId, enabled) => ipcRenderer.invoke('set-auto-resume', sessionId, enabled),
  setModel: (sessionId, model) => ipcRenderer.invoke('set-model', sessionId, model),
  setPermissionMode: (sessionId, mode) => ipcRenderer.invoke('set-permission-mode', sessionId, mode),
  getRuntime: (sessionId) => ipcRenderer.invoke('get-runtime', sessionId),
  findClaude: () => ipcRenderer.invoke('find-claude'),
  getUsage: (force) => ipcRenderer.invoke('get-usage', force),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  listSlashCommands: (cwd) => ipcRenderer.invoke('list-slash-commands', cwd),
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
