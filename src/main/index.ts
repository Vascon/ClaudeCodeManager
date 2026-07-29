import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'path'
import { existsSync } from 'fs'
import { SessionManager } from './claude/sessionManager'
import type { ClaudeSessionInfo, NewSessionRequest, SendPromptRequest } from '../shared/types'

const manager = new SessionManager()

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
    backgroundColor: '#1a1a1a',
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

  manager.attachWindow(win)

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
  ipcMain.handle('new-session', (_e, req: NewSessionRequest) => manager.newSession(req))
  ipcMain.handle('set-auto-resume', (_e, sessionId: string, enabled: boolean) =>
    manager.setAutoResume(sessionId, enabled)
  )
  ipcMain.handle('set-model', (_e, sessionId: string, model: string | null) =>
    manager.setModel(sessionId, model)
  )
  ipcMain.handle('set-permission-mode', (_e, sessionId: string, mode: string) =>
    manager.setPermissionMode(sessionId, mode)
  )
  ipcMain.handle('get-runtime', (_e, sessionId: string) => manager.getRuntime(sessionId))
  ipcMain.handle('find-claude', () => manager.findClaude())
  ipcMain.handle('get-usage', (_e, force?: boolean) => manager.getUsage(Boolean(force)))
  ipcMain.handle('pick-folder', () => manager.pickFolder())
  ipcMain.handle('list-slash-commands', (_e, cwd?: string) => manager.listSlashCommands(cwd))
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
