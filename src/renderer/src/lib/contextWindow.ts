import type { ContextUsage, ContextUsageCategory } from '@shared/types'

export const CONTEXT_CATEGORY_LABELS = {
  messages: 'panel.context.messages',
  system_tools: 'panel.context.systemTools',
  system_prompt: 'panel.context.systemPrompt',
  skills: 'panel.context.skills',
  mcp_tools: 'panel.context.mcpTools',
  mcp_tools_deferred: 'panel.context.deferredMcpTools',
  system_tools_deferred: 'panel.context.deferredSystemTools',
  autocompact_buffer: 'panel.context.autocompact',
  compact_buffer: 'panel.context.compact',
  free_space: 'panel.context.free'
} as const

const order = Object.keys(CONTEXT_CATEGORY_LABELS)

function categoryKind(row: ContextUsageCategory): NonNullable<ContextUsageCategory['kind']> {
  if (row.kind) return row.kind
  if (row.isDeferred || row.id.endsWith('_deferred')) return 'deferred'
  if (row.id === 'free_space') return 'free'
  if (row.id.endsWith('_buffer')) return 'buffer'
  return 'used'
}

export function getContextWindow(usage: ContextUsage) {
  const rows = usage.categories.map((row) => ({ ...row, kind: categoryKind(row) })).sort((a, b) => {
    const rank = (id: string) => {
      const index = order.indexOf(id)
      // Unknown categories still appear, immediately after the known used rows.
      return index < 0 ? order.indexOf('mcp_tools') + 0.5 : index
    }
    return rank(a.id) - rank(b.id)
  })
  const usedRows = rows.filter((row) => row.kind === 'used')
  const breakdown = usedRows.reduce((sum, row) => sum + row.tokens, 0)
  const used = usage.totalTokens ?? breakdown
  const limit = usage.maxTokens
  const percent = usage.percentage ?? (limit ? Math.round(used / limit * 100) : undefined)
  const segments: Array<{ id: string; kind: ContextUsageCategory['kind']; tokens: number; width: number }> = []
  if (limit) {
    // The CLI's headline can be measured while the category estimates differ.
    // Use the headline to bound the blue fill; preserve the estimates in the table.
    const occupied = Math.min(used, limit)
    for (const row of usedRows) {
      if (breakdown > 0 && occupied > 0 && row.tokens > 0) {
        segments.push({ ...row, width: row.tokens / breakdown * occupied / limit * 100 })
      }
    }
    if (breakdown === 0 && occupied > 0) {
      segments.push({ id: 'used', kind: 'used', tokens: used, width: occupied / limit * 100 })
    }
    let remaining = limit - occupied
    for (const row of rows.filter((row) => row.kind === 'buffer')) {
      const visible = Math.min(row.tokens, remaining)
      if (visible > 0) segments.push({ ...row, width: visible / limit * 100 })
      remaining -= visible
    }
    const reportedFree = rows.find((row) => row.kind === 'free')?.tokens
    const free = Math.min(remaining, reportedFree ?? remaining)
    if (free > 0) segments.push({ id: 'free_space', kind: 'free', tokens: free, width: free / limit * 100 })
  }
  return { rows, used, limit, percent, segments }
}

export function compactContextTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens)
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}k`
  return `${(tokens / 1_000_000).toFixed(1)}M`
}
