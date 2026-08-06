import { createReadStream, existsSync, statSync } from 'fs'
import { createInterface } from 'readline'
import type { ChatMessage } from '../../shared/types'
import { clampToolOutput, formatToolCall } from '../../shared/toolDisplay'

/** Plain prose from a message — tool blocks are rendered as their own rows. */
function textBlocks(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const b = block as Record<string, unknown>
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
  }
  return parts.join('\n').trim()
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const b = block as Record<string, unknown>
    if (typeof b.text === 'string') parts.push(b.text)
  }
  return parts.join('\n').trim()
}

export async function readTranscriptMessages(
  transcriptPath: string,
  limit = 200
): Promise<ChatMessage[]> {
  if (!existsSync(transcriptPath)) return []

  const messages: ChatMessage[] = []
  /** tool_use_id → the row waiting for its output. */
  const pendingTools = new Map<string, ChatMessage>()
  let cwd: string | null = null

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
        if (typeof obj.cwd === 'string' && obj.cwd) cwd = obj.cwd

        const msg = obj.message as { role?: string; content?: unknown } | undefined
        if (!msg) return

        const timestamp = String(obj.timestamp ?? new Date().toISOString())
        const uuid = String(obj.uuid ?? `${type}-${messages.length}`)

        // Tool output lands on the row that made the call.
        if (type === 'user' && Array.isArray(msg.content)) {
          for (const block of msg.content as Record<string, unknown>[]) {
            if (!block || block.type !== 'tool_result') continue
            const id = typeof block.tool_use_id === 'string' ? block.tool_use_id : null
            if (!id) continue
            const row = pendingTools.get(id)
            const output = toolResultText(block.content)
            if (row?.tool && output) {
              row.tool.output = clampToolOutput(output)
              row.tool.outputIsError = block.is_error === true
            }
            pendingTools.delete(id)
          }
        }

        const text = textBlocks(msg.content)
        if (text) {
          messages.push({
            id: uuid,
            role: type === 'assistant' ? 'assistant' : 'user',
            text: text.length > 8000 ? text.slice(0, 8000) + '…' : text,
            timestamp
          })
        }

        if (type !== 'assistant' || !Array.isArray(msg.content)) return
        for (const block of msg.content as Record<string, unknown>[]) {
          if (!block || block.type !== 'tool_use' || typeof block.name !== 'string') continue
          if (block.name === 'AskUserQuestion') continue
          const toolUseId = typeof block.id === 'string' ? block.id : undefined
          const display = formatToolCall(
            block.name,
            block.input as Record<string, unknown> | undefined,
            cwd
          )
          const row: ChatMessage = {
            id: `${uuid}-${toolUseId ?? messages.length}`,
            role: 'tool',
            text: '',
            timestamp,
            toolName: block.name,
            tool: {
              name: block.name,
              toolUseId,
              summary: display.summary,
              body: display.body,
              format: display.format
            }
          }
          messages.push(row)
          if (toolUseId) pendingTools.set(toolUseId, row)
        }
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
