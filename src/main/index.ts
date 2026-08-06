import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { join } from 'path'
import { existsSync } from 'fs'
import { SessionManager } from './claude/sessionManager'
import type {
  ClaudeSessionInfo,
  NewSessionRequest,
  PromptDecision,
  SendPromptRequest,
  SessionEvent
} from '../shared/types'
import type { ResumeSettings } from '../shared/resumeStrategy'
import { setUserDataDir } from '../shared/appPaths'

// The CLI computes this path itself (it has no Electron); pin the shared store to
// Electron's own answer so both front-ends read and write the same file.
setUserDataDir(app.getPath('userData'))

const manager = new SessionManager()
const windows: BrowserWindow[] = []

manager.on('session-event', (event: SessionEvent) => {
  for (const win of windows) {
    if (!win.isDestroyed()) win.webContents.send('session-event', event)
  }
})

async function pickFolder(): Promise<string | null> {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
  return result.canceled ? null : result.filePaths[0] ?? null
}

function resolveIcon(): string | undefined {
  const candidates = [
    join(__dirname, '../../build/icon.ico'),
    join(__dirname, '../../build/icon.png'),
    join(process.resourcesPath, 'icon.ico'),
    join(process.resourcesPath, 'icon.png')
  ]
  return candidates.find((p) => existsSync(p))
}

function createWindow(): BrowserWindow {
  const icon = resolveIcon()
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#141414',
    title: 'Claude Code Manager',
    autoHideMenuBar: true,
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  // Show the shell as soon as the first frame is ready — data loads in the UI after.
  win.once('ready-to-show', () => {
    win.show()
  })

  windows.push(win)
  win.on('closed', () => {
    const i = windows.indexOf(win)
    if (i >= 0) windows.splice(i, 1)
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}

function registerIpc(): void {
  ipcMain.handle('list-sessions', () => manager.listSessions())
  ipcMain.handle('get-transcript', (_e, sessionId: string, transcriptPath: string) =>
    manager.getTranscript(sessionId, transcriptPath)
  )
  ipcMain.handle('open-session', (_e, session: ClaudeSessionInfo, autoResume?: boolean) =>
    manager.openSession(session, autoResume)
  )
  ipcMain.handle('close-session', (_e, sessionId: string) => manager.closeSession(sessionId))
  ipcMain.handle('send-prompt', (_e, req: SendPromptRequest) => manager.sendPrompt(req))
  ipcMain.handle('cancel-turn', (_e, sessionId: string) => manager.cancelTurn(sessionId))
  ipcMain.handle('respond-to-prompt', (_e, sessionId: string, decision: PromptDecision) =>
    manager.respondToPrompt(sessionId, decision)
  )
  ipcMain.handle('new-session', (_e, req: NewSessionRequest) => manager.newSession(req))
  ipcMain.handle('delete-session', (_e, session: ClaudeSessionInfo) => manager.deleteSession(session))
  ipcMain.handle('set-auto-resume', (_e, sessionId: string, enabled: boolean) =>
    manager.setAutoResume(sessionId, enabled)
  )
  ipcMain.handle('set-model', (_e, sessionId: string, model: string | null) =>
    manager.setModel(sessionId, model)
  )
  ipcMain.handle('set-permission-mode', (_e, sessionId: string, mode: string) =>
    manager.setPermissionMode(sessionId, mode)
  )
  ipcMain.handle('set-fast-mode', (_e, sessionId: string, enabled: boolean) =>
    manager.setFastMode(sessionId, enabled)
  )
  ipcMain.handle('get-runtime', (_e, sessionId: string) => manager.getRuntime(sessionId))
  ipcMain.handle('find-claude', () => manager.findClaude())
  ipcMain.handle('get-auth-status', () => manager.getAuthStatus())
  ipcMain.handle('start-claude-login', () => manager.startClaudeLogin())
  ipcMain.handle('get-usage', (_e, force?: boolean) => manager.getUsage(Boolean(force)))
  ipcMain.handle('pick-folder', () => pickFolder())
  ipcMain.handle('list-slash-commands', (_e, cwd?: string) => manager.listSlashCommands(cwd))
  ipcMain.handle('get-resume-settings', () => manager.getResumeSettings())
  ipcMain.handle('set-resume-settings', (_e, patch: Partial<ResumeSettings>) =>
    manager.updateResumeSettings(patch)
  )
}

app.whenReady().then(() => {
  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  void manager.dispose().finally(() => {
    if (process.platform !== 'darwin') app.quit()
  })
})
