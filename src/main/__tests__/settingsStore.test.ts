import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

/**
 * The GUI and the CLI are separate processes sharing one file, so these tests are
 * about the contract that keeps them in step: same location, and a cache that
 * notices the other process's writes.
 */

let dir: string

async function loadStore() {
  vi.resetModules()
  const paths = await import('../../shared/appPaths')
  paths.setUserDataDir(dir)
  return import('../settingsStore')
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ccm-settings-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('settingsStore', () => {
  it('returns defaults when no file exists yet', async () => {
    const store = await loadStore()
    expect(store.getResumeSettings()).toEqual({
      autoCompact: false,
      handoffResume: false,
      skipWhenComplete: true,
      prepareThreshold: 85
    })
  })

  it('writes to the shared file so the other front-end can read it', async () => {
    const store = await loadStore()
    store.setResumeSettings({ autoCompact: true, prepareThreshold: 70 })

    const onDisk = JSON.parse(readFileSync(store.getSettingsFilePath(), 'utf8'))
    expect(onDisk.resume.autoCompact).toBe(true)
    expect(onDisk.resume.prepareThreshold).toBe(70)
  })

  it('picks up a change another process made to the file', async () => {
    const store = await loadStore()
    expect(store.getResumeSettings().handoffResume).toBe(false)

    // Stand in for the desktop app writing the same file while the CLI runs.
    const path = store.getSettingsFilePath()
    writeFileSync(
      path,
      JSON.stringify({
        resume: { autoCompact: false, handoffResume: true, skipWhenComplete: true, prepareThreshold: 90 },
        handoffs: {}
      }),
      'utf8'
    )

    expect(store.getResumeSettings().handoffResume).toBe(true)
    expect(store.getResumeSettings().prepareThreshold).toBe(90)
  })

  it('clamps and normalises whatever is on disk', async () => {
    const store = await loadStore()
    writeFileSync(
      store.getSettingsFilePath(),
      JSON.stringify({ resume: { prepareThreshold: 500, skipWhenComplete: 'nope' } }),
      'utf8'
    )
    const settings = store.getResumeSettings()
    expect(settings.prepareThreshold).toBe(99)
    expect(settings.skipWhenComplete).toBe(true)
  })

  it('survives a corrupt file instead of throwing', async () => {
    const store = await loadStore()
    writeFileSync(store.getSettingsFilePath(), '{ not json', 'utf8')
    expect(store.getResumeSettings().prepareThreshold).toBe(85)
  })

  it('remembers the CLI model/mode choice for the next launch', async () => {
    const store = await loadStore()
    expect(store.getCliPreferences()).toEqual({
      model: null,
      permissionMode: null,
      fastMode: false
    })

    store.setCliPreferences({ model: 'sonnet' })
    store.setCliPreferences({ permissionMode: 'plan' })

    // A second process reads the same file.
    const reloaded = await loadStore()
    expect(reloaded.getCliPreferences()).toEqual({
      model: 'sonnet',
      permissionMode: 'plan',
      fastMode: false
    })
  })

  it('treats a blank CLI model as "no preference"', async () => {
    const store = await loadStore()
    store.setCliPreferences({ model: '   ' })
    expect(store.getCliPreferences().model).toBeNull()
  })

  it('keeps CLI preferences and resume settings independent', async () => {
    const store = await loadStore()
    store.setCliPreferences({ model: 'haiku' })
    store.setResumeSettings({ autoCompact: true })

    expect(store.getCliPreferences().model).toBe('haiku')
    expect(store.getResumeSettings().autoCompact).toBe(true)
  })

  it('round-trips handoff notes and drops them once consumed', async () => {
    const store = await loadStore()
    store.saveHandoff('session-1', '  continue with step 3  ')
    expect(store.getHandoff('session-1')).toBe('continue with step 3')

    store.clearHandoff('session-1')
    expect(store.getHandoff('session-1')).toBeNull()
  })
})

describe('appPaths', () => {
  it('derives an Electron-compatible userData directory per platform', async () => {
    vi.resetModules()
    const { getUserDataDir, APP_DIR_NAME } = await import('../../shared/appPaths')
    expect(getUserDataDir()).toContain(APP_DIR_NAME)
  })

  it('lets Electron pin the exact directory it uses', async () => {
    vi.resetModules()
    const paths = await import('../../shared/appPaths')
    paths.setUserDataDir(dir)
    expect(paths.getUserDataDir()).toBe(dir)
  })
})
