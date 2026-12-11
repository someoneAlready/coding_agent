import { useEffect } from 'react'

/** Close a popover when the user clicks outside it or presses Escape. */
export function useDismiss(
  ref: React.RefObject<HTMLElement | null>,
  active: boolean,
  close: () => void
): void {
  useEffect(() => {
    if (!active) return
    const onDown = (event: MouseEvent): void => {
      if (!ref.current?.contains(event.target as Node)) close()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [ref, active, close])
}
