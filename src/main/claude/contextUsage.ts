import type { ContextMcpTool, ContextUsage, ContextUsageCategory } from '@shared/types'

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' ? value as Record<string, unknown> : undefined
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

/** Keep the compact fields the desktop needs; skip the CLI's terminal grid. */
export function parseContextUsage(value: unknown): ContextUsage | null {
  const reply = record(value)
  if (!reply || !Array.isArray(reply.categories)) return null

  const categories: ContextUsageCategory[] = []
  for (const entry of reply.categories) {
    const row = record(entry)
    if (!row || typeof row.name !== 'string') continue
    const tokens = count(row.tokens)
    if (tokens === undefined) continue
    const kind = row.kind === 'used' || row.kind === 'deferred' || row.kind === 'buffer' || row.kind === 'free'
      ? row.kind : undefined
    const id = typeof row.id === 'string' ? row.id : row.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/_+$/, '')
    categories.push({ id, name: row.name, tokens, kind, isDeferred: row.isDeferred === true })
  }

  let mcpTools: ContextMcpTool[] | undefined
  const tools = reply.mcpTools ?? reply.mcp_tools
  if (Array.isArray(tools)) {
    mcpTools = []
    for (const entry of tools) {
      const row = record(entry)
      if (!row || typeof row.name !== 'string') continue
      const tokens = count(row.tokens)
      if (tokens === undefined) continue
      const server = row.serverName ?? row.server_name
      mcpTools.push({
        name: row.name,
        tokens,
        serverName: typeof server === 'string' ? server : undefined,
        isLoaded: typeof row.isLoaded === 'boolean' ? row.isLoaded : undefined
      })
    }
  }

  return {
    categories,
    totalTokens: count(reply.totalTokens ?? reply.total_tokens),
    maxTokens: [reply.rawMaxTokens, reply.raw_max_tokens, reply.maxTokens].map(count).find((n) => n && n > 0),
    percentage: count(reply.percentage),
    mcpTools
  }
}
