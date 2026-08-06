import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RESUME_SETTINGS,
  classifyWorkState,
  normalizeResumeSettings,
  shouldAutoResume,
  shouldPrepareForLimit,
  type ResumeSettings
} from '../resumeStrategy'
import { isSessionLimitMessage } from '../sessionLimit'

const limit = (t: string): boolean => isSessionLimitMessage(t)

function settings(patch: Partial<ResumeSettings> = {}): ResumeSettings {
  return { ...DEFAULT_RESUME_SETTINGS, ...patch }
}

describe('normalizeResumeSettings', () => {
  it('defaults the mutating strategies off and completion-skip on', () => {
    const s = normalizeResumeSettings({})
    expect(s.autoCompact).toBe(false)
    expect(s.handoffResume).toBe(false)
    expect(s.skipWhenComplete).toBe(true)
    expect(s.prepareThreshold).toBe(85)
  })

  it('clamps the threshold into a usable band', () => {
    expect(normalizeResumeSettings({ prepareThreshold: 5 }).prepareThreshold).toBe(50)
    expect(normalizeResumeSettings({ prepareThreshold: 140 }).prepareThreshold).toBe(99)
    expect(normalizeResumeSettings({ prepareThreshold: 'x' }).prepareThreshold).toBe(85)
  })

  it('survives a corrupt settings file', () => {
    expect(normalizeResumeSettings(null)).toEqual(DEFAULT_RESUME_SETTINGS)
    expect(normalizeResumeSettings('nonsense')).toEqual(DEFAULT_RESUME_SETTINGS)
  })
})

describe('shouldPrepareForLimit', () => {
  it('stays off when no strategy is enabled', () => {
    expect(shouldPrepareForLimit(99, settings())).toBe(false)
  })

  it('fires at or above the threshold', () => {
    const s = settings({ autoCompact: true })
    expect(shouldPrepareForLimit(84, s)).toBe(false)
    expect(shouldPrepareForLimit(85, s)).toBe(true)
    expect(shouldPrepareForLimit(97, s)).toBe(true)
  })

  it('ignores a missing utilization reading', () => {
    const s = settings({ handoffResume: true })
    expect(shouldPrepareForLimit(null, s)).toBe(false)
    expect(shouldPrepareForLimit(undefined, s)).toBe(false)
  })
})

describe('classifyWorkState', () => {
  const limitNotice = {
    role: 'assistant',
    text: "You've hit your session limit · resets 8:10pm"
  }

  it('treats a cut-off tool call as unfinished', () => {
    expect(
      classifyWorkState(
        [
          { role: 'user', text: 'сделай рефакторинг' },
          { role: 'assistant', text: '[tool: Edit]', toolName: 'Edit' },
          limitNotice
        ],
        limit
      )
    ).toBe('in_progress')
  })

  it('treats an unanswered user message as unfinished', () => {
    expect(
      classifyWorkState([{ role: 'user', text: 'продолжай' }, limitNotice], limit)
    ).toBe('in_progress')
  })

  it('recognises a clean completion statement', () => {
    expect(
      classifyWorkState(
        [{ role: 'assistant', text: 'Рефакторинг закончен.\n\nЗадача выполнена, все тесты проходят.' }, limitNotice],
        limit
      )
    ).toBe('complete')
    expect(
      classifyWorkState(
        [{ role: 'assistant', text: 'Migration is complete. All tests pass.' }, limitNotice],
        limit
      )
    ).toBe('complete')
  })

  // These must match a completion pattern first, so the veto is what decides.
  it('does not call it done when more work is announced', () => {
    expect(
      classifyWorkState(
        [{ role: 'assistant', text: 'Задача выполнена. Теперь перейду к миграции схемы.' }, limitNotice],
        limit
      )
    ).toBe('unknown')
    expect(
      classifyWorkState(
        [{ role: 'assistant', text: 'The task is done. Next I will wire up the API.' }, limitNotice],
        limit
      )
    ).toBe('unknown')
  })

  it('matches Cyrillic wording that ASCII word boundaries would miss', () => {
    expect(
      classifyWorkState([{ role: 'assistant', text: 'Готово.' }, limitNotice], limit)
    ).toBe('complete')
    expect(
      classifyWorkState(
        [{ role: 'assistant', text: 'Миграция завершена, все тесты проходят.' }, limitNotice],
        limit
      )
    ).toBe('complete')
  })

  it('ignores completion wording buried far above the closing lines', () => {
    const body = ['Задача выполнена для модуля А.', ...Array(8).fill('Промежуточный шаг.')].join('\n')
    expect(classifyWorkState([{ role: 'assistant', text: body }, limitNotice], limit)).toBe('unknown')
  })

  it('returns unknown for an empty or unreadable tail', () => {
    expect(classifyWorkState([], limit)).toBe('unknown')
    expect(classifyWorkState([limitNotice], limit)).toBe('unknown')
  })
})

describe('shouldAutoResume', () => {
  it('skips a finished task when the guard is on', () => {
    const r = shouldAutoResume('complete', settings({ skipWhenComplete: true }))
    expect(r.resume).toBe(false)
    expect(r.reason).toBeTruthy()
  })

  it('resumes anything not clearly finished', () => {
    expect(shouldAutoResume('unknown', settings()).resume).toBe(true)
    expect(shouldAutoResume('in_progress', settings()).resume).toBe(true)
  })

  it('resumes a finished task when the guard is off', () => {
    expect(shouldAutoResume('complete', settings({ skipWhenComplete: false })).resume).toBe(true)
  })
})
