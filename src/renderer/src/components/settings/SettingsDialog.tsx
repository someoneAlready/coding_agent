import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import type { AppSettings } from '@shared/types'
import { Button } from '../common/Button'
import { useT } from '../../i18n'

const MIN_FONT_SIZE = 12
const MAX_FONT_SIZE = 18
const DEFAULT_FONT_SIZE = 14

export function SettingsDialog({
  settings,
  onChange,
  onClose
}: {
  settings: AppSettings
  onChange: (patch: Partial<AppSettings>) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const fontSize = settings.fontSize ?? DEFAULT_FONT_SIZE

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal settings-modal" role="dialog" aria-modal="true" ref={ref}>
        <header className="modal-head">
          <div className="modal-title">{t('settings.title')}</div>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('common.close')}>
            <X size={15} />
          </button>
        </header>

        <div className="modal-body">
          <div className="settings-row">
            <span className="settings-label">{t('settings.language')}</span>
            <div className="segmented">
              {(
                [
                  ['system', t('settings.languageSystem')],
                  ['en', t('settings.languageEn')],
                  ['zh', t('settings.languageZh')]
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`segmented-item ${settings.language === value ? 'is-active' : ''}`}
                  onClick={() => onChange({ language: value })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="settings-row">
            <span className="settings-label">{t('settings.theme')}</span>
            <div className="segmented">
              {(
                [
                  ['system', t('settings.themeSystem')],
                  ['light', t('settings.themeLight')],
                  ['dark', t('settings.themeDark')]
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`segmented-item ${settings.theme === value ? 'is-active' : ''}`}
                  onClick={() => onChange({ theme: value })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="settings-row">
            <span className="settings-label">{t('settings.fontSize')}</span>
            <div className="font-size-control">
              <button
                type="button"
                className="font-size-step"
                onClick={() => fontSize > MIN_FONT_SIZE && onChange({ fontSize: fontSize - 1 })}
                aria-label={t('settings.fontSmaller')}
                disabled={fontSize <= MIN_FONT_SIZE}
              >
                −
              </button>
              <input
                type="range"
                className="font-size-slider"
                min={MIN_FONT_SIZE}
                max={MAX_FONT_SIZE}
                step={1}
                value={fontSize}
                onChange={(event) => onChange({ fontSize: Number(event.target.value) })}
                aria-label={t('settings.fontSize')}
              />
              <button
                type="button"
                className="font-size-step"
                onClick={() => fontSize < MAX_FONT_SIZE && onChange({ fontSize: fontSize + 1 })}
                aria-label={t('settings.fontBigger')}
                disabled={fontSize >= MAX_FONT_SIZE}
              >
                +
              </button>
              <span className="font-size-value">{fontSize}px</span>
            </div>
          </div>

          <div className="settings-row">
            <span className="settings-label">{t('settings.showThinking')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.showThinking}
              className={`switch ${settings.showThinking ? 'is-on' : ''}`}
              onClick={() => onChange({ showThinking: !settings.showThinking })}
            >
              <span className="switch-knob" />
            </button>
          </div>
        </div>

        <footer className="modal-foot">
          <div className="modal-foot-left" />
          <div className="modal-foot-right">
            <Button variant="primary" onClick={onClose}>
              {t('common.close')}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  )
}
