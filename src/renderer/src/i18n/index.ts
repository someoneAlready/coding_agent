import { useCallback } from 'react'
import { useStore } from '../store'
import { resolveLanguage, translate, type Language, type MessageKey } from './messages'

export type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string

export function useLanguage(): Language {
  const settings = useStore((s) => s.settings)
  const locale = useStore((s) => s.locale)
  return resolveLanguage(settings?.language, locale)
}

/** Returns a translator bound to the current language. */
export function useT(): Translate {
  const language = useLanguage()
  return useCallback<Translate>((key, vars) => translate(language, key, vars), [language])
}

export { resolveLanguage, translate }
export type { Language, MessageKey }
