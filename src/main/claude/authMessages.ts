/** Pure helpers for Claude Code CLI auth failure messaging (no Node I/O). */

export function isAuthFailureMessage(text: string | null | undefined): boolean {
  if (!text) return false
  return /failed to authenticate|oauth session expired|could not be refreshed|not logged in|authentication_error|invalid authentication/i.test(
    text
  )
}

export function formatAuthFailureMessage(raw: string): string {
  return (
    `${raw}\n\n` +
    'Claude Code Manager uses the Claude Code CLI (not the desktop Claude app). ' +
    'Sign in with: claude auth login — or use the Login button in the sidebar.'
  )
}
