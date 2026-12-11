import { Coins, Clock, CornerDownLeft, Square } from 'lucide-react'
import type { TurnResult } from '@shared/types'
import { formatCost, formatDuration } from '../../lib/format'
import { useT } from '../../i18n'

export function TurnFooter({ result }: { result: TurnResult }): React.JSX.Element {
  const t = useT()
  if (result.interrupted) {
    return (
      <div className="turn-footer">
        <span className="turn-stat">
          <Square size={10} /> {t('chat.stopped')}
        </span>
      </div>
    )
  }
  if (result.isError) {
    return (
      <div className="turn-footer turn-footer--error">
        <span className="turn-error-label">{t('chat.turnFailed')}</span>
        {result.result && <span className="turn-error-text">{result.result.slice(0, 400)}</span>}
      </div>
    )
  }
  if (!result.durationMs && !result.totalCostUsd) return <></>

  return (
    <div className="turn-footer">
      {result.durationMs ? (
        <span className="turn-stat">
          <Clock size={11} /> {formatDuration(result.durationMs)}
        </span>
      ) : null}
      {result.totalCostUsd != null ? (
        <span className="turn-stat">
          <Coins size={11} /> {formatCost(result.totalCostUsd)}
        </span>
      ) : null}
      {result.numTurns != null && result.numTurns > 1 ? (
        <span className="turn-stat">
          <CornerDownLeft size={11} /> {t('chat.turns', { count: result.numTurns })}
        </span>
      ) : null}
    </div>
  )
}
