import { createReadStream, existsSync, statSync } from 'fs'
import { createInterface } from 'readline'
import type { ChatMessage } from '../../shared/types'

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const b = block as Record<string, unknown>
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
    else if (b.type === 'tool_use') {
      const name = typeof b.name === 'string' ? b.name : 'tool'
      parts.push(`[tool: ${name}]`)
    } else if (b.type === 'tool_result') {
      const c = b.content
      if (typeof c === 'string') parts.push(c.slice(0, 2000))
      else if (Array.isArray(c)) {
        for (const inner of c) {
          if (inner && typeof inner === 'object' && (inner as { text?: string }).text) {
            parts.push(String((inner as { text: string }).text).slice(0, 2000))
          }
        }
      }
    }
  }
  return parts.join('\n').trim()
}

export async function readTranscriptMessages(
  transcriptPath: string,
  limit = 200
): Promise<ChatMessage[]> {
  if (!existsSync(transcriptPath)) return []

  const messages: ChatMessage[] = []
  const stat = statSync(transcriptPath)
  // For huge files, only read the last ~2MB
  const maxBytes = 2_000_000
  const start = Math.max(0, stat.size - maxBytes)

  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(transcriptPath, {
      encoding: 'utf8',
      start
    })
    const rl = createInterface({ input: stream, crlfDelay: Infinity })
    let skippedFirst = start > 0

    rl.on('line', (line) => {
      if (skippedFirst) {
        skippedFirst = false
        return
      }
      if (!line.trim()) return
      try {
        const obj = JSON.parse(line) as Record<string, unknown>
        const type = obj.type as string | undefined
        if (type !== 'user' && type !== 'assistant') return

        const msg = obj.message as { role?: string; content?: unknown } | undefined
        if (!msg) return

        const text = contentToText(msg.content)
        if (!text) return

        // Skip pure tool_result noise in compact view unless short
        const isToolResult =
          Array.isArray(msg.content) &&
          (msg.content as { type?: string }[]).every((b) => b?.type === 'tool_result')

        const role: ChatMessage['role'] =
          type === 'assistant' ? 'assistant' : isToolResult ? 'tool' : 'user'

        let toolName: string | undefined
        if (type === 'assistant' && Array.isArray(msg.content)) {
          const tool = (msg.content as { type?: string; name?: string }[]).find(
            (b) => b.type === 'tool_use'
          )
          if (tool?.name) toolName = tool.name
        }

        messages.push({
          id: String(obj.uuid ?? `${type}-${messages.length}`),
          role,
          text: text.length > 8000 ? text.slice(0, 8000) + '…' : text,
          timestamp: String(obj.timestamp ?? new Date().toISOString()),
          toolName,
          meta: toolName
            ? `Used ${toolName}`
            : isToolResult
              ? 'Tool result'
              : undefined
        })
      } catch {
        // ignore
      }
    })
    rl.on('close', () => resolve())
    rl.on('error', reject)
    stream.on('error', reject)
  })

  if (messages.length > limit) return messages.slice(-limit)
  return messages
}
