import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cachedModelCatalog, refreshModelCatalog } from '../src/main/claude/models'

const cli = String.raw`
const base = { value: 'default', label: 'Default', description: '' }
let models = [base, { ...base, value: 'claude-old' }]
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)
  if (frame.type !== 'control_request') process.exit(1)
  const subtype = frame.request.subtype
  if (subtype === 'list_models' && process.env.FAIL_LIST) process.exit(1)
  const response = subtype === 'get_settings'
    ? { effective: { env: {
        CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1',
        CLAUDE_CODE_GATEWAY_MODEL_DISCOVERY_TIMEOUT_MS: '100'
      } } }
    : { models }
  if (subtype === 'get_settings') {
    // The initial list is stale, until gateway discovery finishes.
    setTimeout(() => { models = [base, { ...base, value: process.env.DISCOVERED_MODEL }] }, 75)
  }
  process.stdout.write(JSON.stringify({ type: 'control_response', response: {
    subtype: 'success', request_id: frame.request_id, response
  } }) + '\n')
})
`

test('refreshes the cached catalog on launch, waits for gateway discovery, and preserves the cache on failure', { timeout: 10000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-models-test-'))
  const originalHome = process.env.CLAUDE_DESKTOP_HOME
  process.env.CLAUDE_DESKTOP_HOME = dir
  t.after(() => {
    if (originalHome === undefined) delete process.env.CLAUDE_DESKTOP_HOME
    else process.env.CLAUDE_DESKTOP_HOME = originalHome
    rmSync(dir, { recursive: true, force: true })
  })
  const settingsFile = join(dir, 'settings.json')
  const binary = join(dir, 'fake-claude')
  writeFileSync(settingsFile, JSON.stringify({ modelCatalog: [{ value: 'claude-cached', label: 'Cached' }] }))
  writeFileSync(binary, `#!${process.execPath}\n${cli}`, { mode: 0o700 })

  assert.equal(cachedModelCatalog()?.models[0].value, 'claude-cached')
  const env = { DISCOVERED_MODEL: 'claude-new' }
  const first = refreshModelCatalog(binary, env)
  assert.equal(refreshModelCatalog(binary, env), first)
  const fresh = await first
  assert.deepEqual(fresh?.models.map((model) => model.value), ['default', 'claude-new'])
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')).modelCatalog, fresh?.models)

  const next = await refreshModelCatalog(binary, { DISCOVERED_MODEL: 'claude-next' })
  assert.deepEqual(next?.models.map((model) => model.value), ['default', 'claude-next'])
  assert.deepEqual(await refreshModelCatalog(binary, { FAIL_LIST: '1' }), next)
  assert.deepEqual(cachedModelCatalog(), next)
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')).modelCatalog, next?.models)
})
