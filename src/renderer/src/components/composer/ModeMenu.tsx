import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { EFFORT_LEVELS, type EffortLevel, type ModelOption, type PermissionMode } from '@shared/types'
import { useT, type MessageKey } from '../../i18n'

const MODES: Array<{ value: PermissionMode; label: MessageKey; hint: MessageKey }> = [
  { value: 'default', label: 'mode.ask', hint: 'mode.ask.hint' },
  { value: 'auto', label: 'mode.auto', hint: 'mode.auto.hint' },
  { value: 'acceptEdits', label: 'mode.acceptEdits', hint: 'mode.acceptEdits.hint' },
  { value: 'plan', label: 'mode.plan', hint: 'mode.plan.hint' },
  { value: 'dontAsk', label: 'mode.dontAsk', hint: 'mode.dontAsk.hint' },
  { value: 'bypassPermissions', label: 'mode.bypass', hint: 'mode.bypass.hint' }
]

/** Close the popover when the user clicks anywhere outside its menu. */
function useDismiss(
  ref: React.RefObject<HTMLElement | null>,
  open: boolean,
  setOpen: (value: boolean) => void
): void {
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open, ref, setOpen])
}

/** Permission-mode picker: one trigger, one popover. */
export function ModeMenu({
  mode,
  onChangeMode
}: {
  mode: PermissionMode
  onChangeMode: (mode: PermissionMode) => void
}): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const active = MODES.find((m) => m.value === mode) ?? MODES[0]
  useDismiss(ref, open, setOpen)

  return (
    <div className="mode-menu" ref={ref}>
      <button
        type="button"
        className="mode-trigger"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="mode-trigger-label">{t(active.label)}</span>
        <ChevronDown size={11} />
      </button>
      {open && (
        <div className="mode-popover">
          <div className="mode-popover-head">{t('mode.permissionMode')}</div>
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              className={`mode-option ${m.value === mode ? 'is-active' : ''}`}
              onClick={() => {
                onChangeMode(m.value)
                setOpen(false)
              }}
            >
              <span className="mode-option-check">
                {m.value === mode ? <Check size={11} /> : null}
              </span>
              <span className="mode-option-body">
                <span className="mode-option-label">{t(m.label)}</span>
                <span className="mode-option-hint">{t(m.hint)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Used until the CLI's list_models lands (it needs a live session process). */
const FALLBACK_MODELS: ModelOption[] = ['default', 'opus', 'sonnet', 'haiku'].map((value) => ({
  value,
  displayName: value
}))

/** Model picker: a second trigger next to the permission mode. */
export function ModelMenu({
  currentModel,
  models,
  onLoadModels,
  onChangeModel
}: {
  currentModel: string | null
  models: ModelOption[]
  onLoadModels: () => void
  onChangeModel: (model: string) => void
}): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(ref, open, setOpen)

  // Ask for the CLI's model catalog the first time the menu opens.
  useEffect(() => {
    if (open) onLoadModels()
  }, [open, onLoadModels])

  const modelList = useMemo<ModelOption[]>(() => {
    const source = models.length > 0 ? models : FALLBACK_MODELS
    const withDefault = source.some((m) => m.value === 'default')
    if (withDefault) return source
    return [{ value: 'default', displayName: t('mode.modelDefault') }, ...source]
  }, [models, t])

  const isActiveModel = (option: ModelOption): boolean =>
    option.value === currentModel ||
    (option.resolvedModel != null && option.resolvedModel === currentModel)

  // Trigger label: prefer the display name, else shorten the raw model id.
  const label = useMemo(() => {
    if (!currentModel) return t('mode.modelDefault')
    const match = modelList.find(isActiveModel)
    if (match) return match.displayName || match.value
    return currentModel.replace(/^claude-/, '').replace(/-\d{8}$/, '')
  }, [currentModel, modelList, t])

  return (
    <div className="mode-menu" ref={ref}>
      <button
        type="button"
        className="mode-trigger"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={currentModel ?? t('mode.modelDefault')}
      >
        <span className="mode-trigger-label">{label}</span>
        <ChevronDown size={11} />
      </button>
      {open && (
        <div className="mode-popover">
          <div className="mode-popover-head">
            {t('mode.model')}
            {currentModel && <span className="mode-popover-current">{currentModel}</span>}
          </div>
          <div className="mode-model-list">
            {modelList.map((model) => (
              <button
                key={model.value}
                type="button"
                className={`mode-model-item ${isActiveModel(model) ? 'is-active' : ''}`}
                onClick={() => {
                  onChangeModel(model.value)
                  setOpen(false)
                }}
              >
                <span className="mode-model-check">
                  {isActiveModel(model) ? <Check size={11} /> : null}
                </span>
                <span className="mode-model-body">
                  <span className="mode-model-name">{model.displayName || model.value}</span>
                  {model.description && (
                    <span className="mode-model-desc">{model.description}</span>
                  )}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function EffortMenu({
  effort,
  model,
  disabled,
  onChangeEffort
}: {
  effort: EffortLevel | null
  model?: ModelOption
  disabled: boolean
  onChangeEffort: (effort: EffortLevel | null) => void
}): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(ref, open, setOpen)

  const levels = model?.supportsEffort === false
    ? []
    : EFFORT_LEVELS.filter((level) => model?.supportedEffortLevels?.includes(level) ?? true)
  const label = (level: EffortLevel | null): string => t(level === null ? 'effort.auto' : `effort.${level}`)
  const title = `${t('effort.label')}: ${label(effort)}`

  return (
    <div className="mode-menu" ref={ref} onKeyDown={(event) => {
      if (event.key === 'Escape') {
        setOpen(false)
        ref.current?.querySelector('button')?.focus()
      }
    }}>
      <button
        type="button"
        className="mode-trigger"
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open && !disabled}
        title={title}
      >
        <span className="mode-trigger-label">{title}</span>
        <ChevronDown size={11} />
      </button>
      {open && !disabled && (
        <div className="mode-popover effort-popover">
          <div className="mode-popover-head">{t('effort.label')}</div>
          {levels.length === 0 && <div className="effort-hint">{t('effort.unavailable')}</div>}
          {[null, ...levels].map((level) => (
            <button
              key={level ?? 'auto'}
              type="button"
              aria-pressed={level === effort}
              className={`mode-option ${level === effort ? 'is-active' : ''}`}
              onClick={() => {
                onChangeEffort(level)
                setOpen(false)
              }}
            >
              <span className="mode-option-check">{level === effort && <Check size={11} />}</span>
              <span className="mode-option-label">{label(level)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
