import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseContextUsage } from '../src/main/claude/contextUsage'
import { compactContextTokens, getContextWindow } from '../src/renderer/src/lib/contextWindow'

test('uses the reported occupancy and window, retaining all breakdown rows and the MCP catalog', () => {
  const usage = parseContextUsage({
    totalTokens: 161300, maxTokens: 1000000, rawMaxTokens: 200000, percentage: 81,
    categories: [
      { id: 'free_space', name: 'Free space', tokens: 0, kind: 'free' },
      { id: 'mcp_tools_deferred', name: 'Deferred MCP tools', tokens: 89300, kind: 'deferred' },
      { id: 'system_tools', name: 'System tools', tokens: 8700, kind: 'used' },
      { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33000, kind: 'buffer' },
      { id: 'messages', name: 'Messages', tokens: 155400, kind: 'used' }
    ],
    mcpTools: [{ name: 'mcp__fixture__read', tokens: 321, serverName: 'fixture', isLoaded: false }]
  })!
  const context = getContextWindow(usage)
  assert.equal(context.used, 161300)
  assert.equal(context.limit, 200000)
  assert.equal(context.percent, 81)
  assert.deepEqual(context.rows.map(({ id }) => id), ['messages', 'system_tools', 'mcp_tools_deferred', 'autocompact_buffer', 'free_space'])
  assert.ok(!context.segments.some(({ kind }) => kind === 'deferred'))
  const blueWidth = context.segments.filter(({ kind }) => kind === 'used').reduce((sum, { width }) => sum + width, 0)
  assert.ok(Math.abs(blueWidth - 80.65) < 1e-8)
  assert.deepEqual(usage.mcpTools, [{ name: 'mcp__fixture__read', tokens: 321, serverName: 'fixture', isLoaded: false }])
  assert.equal(compactContextTokens(context.limit), '200.0k')
})

test('legacy rows exclude deferred, reserve and free space from inferred usage', () => {
  const usage = parseContextUsage({ maxTokens: 100, categories: [
    { id: 'messages', name: 'Messages', tokens: 7 },
    { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 200 },
    { id: 'compact_buffer', name: 'Compaction buffer', tokens: 20 },
    { id: 'free_space', name: 'Free', tokens: 73 }
  ] })!
  const context = getContextWindow(usage)
  assert.equal(context.used, 7)
  assert.equal(context.percent, 7)
  assert.deepEqual(context.segments.map(({ kind, width }) => [kind, Math.round(width)]), [['used', 7], ['buffer', 20], ['free', 73]])
})

test('over-capacity values stay visible without overflowing the bar', () => {
  const usage = parseContextUsage({ total_tokens: 300, raw_max_tokens: 200, categories: [] })!
  const context = getContextWindow(usage)
  assert.equal(context.percent, 150)
  assert.deepEqual(context.segments.map(({ kind, width }) => [kind, width]), [['used', 100]])
  assert.equal(parseContextUsage(null), null)
})
