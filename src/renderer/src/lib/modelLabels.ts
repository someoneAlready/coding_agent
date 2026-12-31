import type { ModelOption } from '@shared/types'

type TranslateModelFallback = (key: 'mode.modelDefault' | 'mode.modelUnknown') => string

const GATEWAY_PREFIX = /^(?:anthropic\/)?claude-ccr-h/i
const BUILTIN_LABELS = new Map([['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']])

function modelKey(model: string): string {
  return model.replace(GATEWAY_PREFIX, 'claude-ccr-h')
}

export function findModelOption(model: string | null | undefined, models: ModelOption[]): ModelOption | undefined {
  const key = modelKey(model || 'default')
  const resolvesToModel = (option: ModelOption): boolean =>
    !!option.resolvedModel && modelKey(option.resolvedModel) === key
  return models.find((option) => modelKey(option.value) === key) ??
    models.find((option) => option.value !== 'default' && resolvesToModel(option)) ??
    models.find(resolvesToModel)
}

/** CCR encodes the route as UTF-8 hex. Use it only when the CLI catalog has no usable label. */
function decodeGatewayModel(model: string): string | undefined {
  const match = /^claude-ccr-h((?:[0-9a-f]{2})+)(\[\d+[km]\])?$/i.exec(modelKey(model))
  if (!match) return undefined
  const [, hex, suffix = ''] = match
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  try {
    const name = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return name && !/[\s\p{Cc}]/u.test(name) ? name + suffix : undefined
  } catch {
    return undefined
  }
}

export function modelLabel(model: string | null | undefined, models: ModelOption[], t: TranslateModelFallback): string {
  const id = model || 'default'
  const option = findModelOption(id, models)
  // The default preset describes how to select a model, not the name of its resolved model.
  const name = option?.value === 'default' && id !== 'default' ? undefined : option?.displayName?.trim()
  if (name && !GATEWAY_PREFIX.test(name)) return name
  if (id === 'default') return t('mode.modelDefault')
  if (GATEWAY_PREFIX.test(id)) return decodeGatewayModel(id) ?? t('mode.modelUnknown')
  return BUILTIN_LABELS.get(id) ?? id
}

/** Cost is CLI-formatted text, not structured model metadata. Keep its layout and native labels. */
export function formatCostModelNames(cost: string, models: ModelOption[], t: TranslateModelFallback): string {
  return cost.replace(/\b(?:(?:anthropic\/)?claude-)?ccr-h[\w.-]*(?:\[\d+[km]\])?/gi, (id) =>
    modelLabel(GATEWAY_PREFIX.test(id) ? id : `claude-${id}`, models, t))
}
