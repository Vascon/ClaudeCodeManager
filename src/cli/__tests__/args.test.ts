import { describe, expect, it } from 'vitest'
import { resolve } from 'path'
import { ArgError, parseArgs } from '../args'

describe('parseArgs', () => {
  it('defaults to a new session in the current directory with auto-resume on', () => {
    const args = parseArgs([])
    expect(args.command).toBe('run')
    expect(args.cwd).toBe(process.cwd())
    expect(args.autoResume).toBe(true)
    expect(args.resume).toBeUndefined()
    expect(args.initialPrompt).toBeNull()
  })

  it('treats trailing words as the first prompt', () => {
    expect(parseArgs(['fix', 'the', 'flaky', 'test']).initialPrompt).toBe('fix the flaky test')
  })

  it('keeps a leading word as a prompt when it is not a subcommand', () => {
    const args = parseArgs(['refactor', 'the', 'installer'])
    expect(args.command).toBe('run')
    expect(args.initialPrompt).toBe('refactor the installer')
  })

  it('recognises subcommands only in first position', () => {
    expect(parseArgs(['doctor']).command).toBe('doctor')
    expect(parseArgs(['--verbose', 'doctor']).command).toBe('run')
  })

  it('reads --resume with and without an id', () => {
    expect(parseArgs(['--resume']).resume).toBe('')
    expect(parseArgs(['--resume', 'abc-123']).resume).toBe('abc-123')
    // A following flag must not be eaten as the id.
    expect(parseArgs(['--resume', '--verbose']).resume).toBe('')
  })

  it('accepts --auto-resume with an optional on/off word', () => {
    expect(parseArgs(['--auto-resume']).autoResume).toBe(true)
    expect(parseArgs(['--auto-resume', 'off']).autoResume).toBe(false)
    expect(parseArgs(['--no-auto-resume']).autoResume).toBe(false)
    // "off" only counts as the flag's value, never as the prompt.
    expect(parseArgs(['--auto-resume', 'off', 'do', 'it']).initialPrompt).toBe('do it')
  })

  it('supports --flag=value form', () => {
    expect(parseArgs(['--model=sonnet']).model).toBe('sonnet')
    expect(parseArgs(['--permission-mode=plan']).permissionMode).toBe('plan')
  })

  it('resolves --cwd to an absolute path', () => {
    expect(parseArgs(['--cwd', '.']).cwd).toBe(resolve('.'))
  })

  it('collects the print prompt from either the flag or trailing words', () => {
    expect(parseArgs(['-p', 'hello']).print).toBe('hello')
    expect(parseArgs(['-p', '--verbose', 'hello', 'there']).print).toBe('hello there')
  })

  it('rejects unknown options and an empty -p', () => {
    expect(() => parseArgs(['--nope'])).toThrow(ArgError)
    expect(() => parseArgs(['-p'])).toThrow(ArgError)
  })
})
