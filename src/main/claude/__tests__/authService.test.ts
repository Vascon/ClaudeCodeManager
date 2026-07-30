import { describe, expect, it } from 'vitest'
import { formatAuthFailureMessage, isAuthFailureMessage } from '../authMessages'

describe('authMessages helpers', () => {
  it('detects OAuth / authenticate failures', () => {
    expect(
      isAuthFailureMessage('Failed to authenticate: OAuth session expired and could not be refreshed')
    ).toBe(true)
    expect(isAuthFailureMessage('API Error: authentication_error')).toBe(true)
    expect(isAuthFailureMessage('Edit failed: file locked')).toBe(false)
  })

  it('adds CLI vs desktop Claude guidance', () => {
    const msg = formatAuthFailureMessage('Failed to authenticate: OAuth session expired')
    expect(msg).toContain('Failed to authenticate: OAuth session expired')
    expect(msg).toContain('Claude Code CLI')
    expect(msg).toContain('claude auth login')
  })
})
