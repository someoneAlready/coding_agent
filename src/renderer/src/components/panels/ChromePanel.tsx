import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ArrowLeft, Globe, Maximize2, RefreshCw, X } from 'lucide-react'
import type { ChromeInput, ChromeSubscription } from '@shared/types'
import { ChromeSurface, type ChromeFrame } from './ChromeSurface'
import { useT } from '../../i18n'
import { IconButton } from '../common/Button'

interface ChromePanelProps {
  localId?: string
  running: boolean
  visible: boolean
  onDetected: () => void
}

export function ChromePanel({ localId, running, visible, onDetected }: ChromePanelProps): React.JSX.Element | null {
  const t = useT()
  const dialog = useRef<HTMLDialogElement>(null)
  const [names, setNames] = useState<string[]>([])
  const updateNames = useEffectEvent((next: string[]) => {
    if (!visible && next.some((name) => !names.includes(name))) onDetected()
    setNames(next)
  })
  const [selected, setSelected] = useState('')
  const [active, setActive] = useState<string | null>(null)
  const [host, setHost] = useState('')
  const [backStream, setBackStream] = useState<number | null>(null)
  const [frame, setFrame] = useState<ChromeFrame | null>(null)
  const subscription = useRef<ChromeSubscription | null>(null)
  const [retry, setRetry] = useState(false)
  const [inputError, setInputError] = useState(false)
  const watching = visible || running

  useEffect(() => {
    setFrame(null)
    setBackStream(null)
    setHost('')
    setRetry(false)
    if (!localId || !watching) return
    // Only paint the newest frame if IPC delivers a burst after a slow render.
    // Pointer and keyboard events never wait for this presentation path.
    let latest: ChromeFrame | null = null
    let paint: number | undefined
    function present() {
      paint = undefined
      if (!latest) return
      setFrame(latest)
      latest = null
      setRetry(false)
    }
    const current = window.claude.watchChrome(localId, visible ? selected : null, (event) => {
      if (event.type === 'sessions' || event.type === 'disconnected') latest = null
      switch (event.type) {
        case 'inputError':
          setInputError(true)
          break
        case 'sessions':
          setInputError(false)
          updateNames(event.names)
          if (selected && !event.names.includes(selected)) setSelected('')
          setActive(event.active)
          setFrame(null)
          setHost('')
          setRetry(false)
          break
        case 'history':
          setBackStream(event.canGoBack ? event.stream : null)
          break
        case 'page':
          setHost(event.host)
          break
        case 'frame':
          latest = event
          paint ??= requestAnimationFrame(present)
          break
        case 'disconnected':
          setFrame(null)
          setHost('')
          setRetry(true)
          break
      }
    })
    subscription.current = current
    return () => {
      if (paint !== undefined) cancelAnimationFrame(paint)
      subscription.current = null
      current.stop()
    }
  }, [localId, watching, visible, selected])

  function send(input: ChromeInput): void {
    if (input.type !== 'input_mouse' || input.eventType === 'mousePressed') setInputError(false)
    if (frame) subscription.current?.send(frame.stream, input)
  }

  const back = (
    <IconButton label={t('chrome.back')} disabled={frame?.stream !== backStream} onClick={() => send({ type: 'back' })}>
      <ArrowLeft size={16} />
    </IconButton>
  )
  const reload = (
    <IconButton label={t('chrome.reload')} disabled={!frame} onClick={() => send({ type: 'reload' })}>
      <RefreshCw size={14} />
    </IconButton>
  )
  const error = inputError && <div className="chrome-input-error" role="alert">{t('chrome.inputError')}</div>

  if (!visible) return null
  if (!active) {
    return (
      <div className="chrome-empty">
        <Globe size={24} aria-hidden="true" />
        <strong>{t('chrome.waiting')}</strong>
        {t('chrome.hint')}
      </div>
    )
  }
  const title = host || 'Chrome'
  return (
    <div className="panel-body chrome-preview">
      {names.length > 1 && (
        <select aria-label={t('chrome.session')} value={active} onChange={(e) => setSelected(e.target.value)}>
          {names.map((name) => <option key={name}>{name}</option>)}
        </select>
      )}
      <div className="chrome-toolbar">
        {back}
        <Globe size={14} aria-hidden="true" />
        <span title={title}>{title}</span>
        {reload}
        {frame && (
          <IconButton label={t('chrome.expand')} onClick={() => {
            dialog.current?.showModal()
            dialog.current?.querySelector('textarea')?.focus({ preventScroll: true })
          }}>
            <Maximize2 size={14} />
          </IconButton>
        )}
      </div>
      {frame ? (
        <>
          <ChromeSurface key={frame.stream} frame={frame} label={title} send={send} />
          {error || <div className="chrome-status">{t('chrome.live')}</div>}
          <dialog className="chrome-dialog" ref={dialog} aria-label={title}>
            <div className="chrome-toolbar">
              {back}
              <span>{title}</span>
              {reload}
              <IconButton label={t('common.close')} onClick={() => dialog.current?.close()}><X size={16} /></IconButton>
            </div>
            <ChromeSurface key={frame.stream} frame={frame} label={title} send={send} />
            {error}
          </dialog>
        </>
      ) : <div className="panel-empty" role="status">{t(retry ? 'chrome.retry' : 'chrome.connecting')}</div>}
    </div>
  )
}
