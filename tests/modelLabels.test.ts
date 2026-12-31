import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ModelOption } from '@shared/types'
import { findModelOption, formatCostModelNames, modelLabel } from '../src/renderer/src/lib/modelLabels'

const t = (key: string): string => key === 'mode.modelDefault' ? '默认' : '未知模型'
const codex = 'anthropic/claude-ccr-h636f6465782f6770742d362e322d736f6c'
const catalog: ModelOption[] = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus' },
  { value: codex, resolvedModel: codex, displayName: 'codex/gpt-6.2-sol' },
  { value: 'custom', resolvedModel: `${codex}[1m]`, displayName: 'Codex XL (1M context)' }
]

test('uses the CLI display name for model values and resolved routing IDs', () => {
  assert.equal(modelLabel(codex, catalog, t), 'codex/gpt-6.2-sol')
  assert.equal(modelLabel(codex.replace('anthropic/', ''), catalog, t), 'codex/gpt-6.2-sol')
  assert.equal(modelLabel(`${codex}[1m]`, catalog, t), 'Codex XL (1M context)')
  assert.equal(modelLabel('custom', catalog, t), 'Codex XL (1M context)')
  assert.equal(findModelOption(`${codex}[1m]`, catalog)?.value, 'custom')
})

test('prefers a model entry over the default preset when matching a resolved model', () => {
  assert.equal(modelLabel('claude-opus-5-5', catalog, t), 'Opus')
  assert.equal(modelLabel('default', catalog, t), 'Default (recommended)')
  assert.equal(modelLabel(null, [], t), '默认')
  assert.equal(modelLabel('opus', [], t), 'Opus')
  assert.equal(modelLabel('provider/custom-model', [], t), 'provider/custom-model')
  assert.equal(modelLabel(codex, [{ ...catalog[0], resolvedModel: codex }], t), 'codex/gpt-6.2-sol')
})

test('falls back to the decoded gateway route but never shows an undecodable ID', () => {
  assert.equal(modelLabel(`${codex}[1m]`, [], t), 'codex/gpt-6.2-sol[1m]')
  assert.equal(modelLabel(codex, [{ value: codex, displayName: codex }], t), 'codex/gpt-6.2-sol')
  assert.equal(modelLabel('anthropic/claude-ccr-h63f', [], t), '未知模型')
  assert.equal(modelLabel('claude-ccr-hff', [], t), '未知模型')
})

test('formats encoded model labels in the CLI cost report without changing usage or totals', () => {
  const cost = `Estimated cost:  $0.0123\nUsage by model:\n  ${codex}:  12 input ($0.0123)\n  ${codex.split('claude-')[1]}[1m]:  2 output\n  Opus:  1 output`
  assert.equal(formatCostModelNames(cost, catalog, t),
    'Estimated cost:  $0.0123\nUsage by model:\n  codex/gpt-6.2-sol:  12 input ($0.0123)\n  Codex XL (1M context):  2 output\n  Opus:  1 output')
})
