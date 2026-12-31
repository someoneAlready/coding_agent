import { useEffect, useState } from 'react'
import { Cpu } from 'lucide-react'
import type { SessionState } from '../../store'
import { useStore } from '../../store'
import { formatTokens } from '../../lib/format'
import { formatCostModelNames, modelLabel } from '../../lib/modelLabels'
import { Pill } from '../common/Button'
import { useT } from '../../i18n'
import { ContextWindow } from './ContextWindow'
import { WorktreeCode } from './WorktreeCode'

const AUTO_REFRESH_MS = 5000

type RightPanelProps = { session: SessionState; onCommit: (localId: string) => void }

export function RightPanel({ session, onCommit }: RightPanelProps): React.JSX.Element {
  const t = useT()
  return (
    <aside className="right-panel">
      <div className="panel-tabs">
        <span className="panel-tab is-active">{t('panel.context')}</span>
      </div>
      <RightPanelBody session={session} onCommit={onCommit} />
    </aside>
  )
}

/** Context / MCP / tool catalog, hosted inside whatever tab strip the caller renders. */
export function RightPanelBody({ session, onCommit }: RightPanelProps): React.JSX.Element {
  const t = useT()
  const models = useStore((s) => s.models)
  const currentModelLabel = modelLabel(session.model ?? session.init?.model, models, t)
  const [cost, setCost] = useState<string | null>(null)
  const [loadingCost, setLoadingCost] = useState(false)

  useEffect(() => {
    setCost(null)
  }, [session.localId])

  const refreshCost = async (): Promise<void> => {
    setLoadingCost(true)
    setCost(await window.claude.getSessionCost(session.localId))
    setLoadingCost(false)
  }

  const refreshContext = async (): Promise<void> => {
    const result = await window.claude.getContextUsage(session.localId)
    if (result) useStore.getState().setContextUsage(session.localId, result)
  }

  // Live sessions auto-refresh both widgets: once when mounted, when a turn
  // finishes, and on an interval while the panel is visible.
  const alive = Boolean(session.init) && !session.exited
  useEffect(() => {
    if (!alive) return
    let cancelled = false
    const refresh = (): void => {
      if (cancelled) return
      void refreshContext().catch(() => {})
      void window.claude
        .getSessionCost(session.localId)
        .then((value) => {
          if (!cancelled) setCost(value)
        })
        .catch(() => {})
    }
    refresh()
    const timer = setInterval(refresh, AUTO_REFRESH_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.localId, alive, session.running])

  return (
    <>
      <div className="panel-body">
        <>
                <div className="panel-section">
                  <div className="panel-section-head">
                    <span>{t('panel.model')} · {session.permissionMode}</span>
                  </div>
                  <div className="panel-row">
                    <Cpu size={12} />
                    <span className="panel-mono" title={currentModelLabel}>{currentModelLabel}</span>
                  </div>
                  {session.lastResult?.usage && (
                    <div className="panel-kv">
                      {Object.entries(session.lastResult.usage)
                        .filter(([, v]) => typeof v === 'number')
                        .map(([key, value]) => (
                          <div key={key} className="kv-row">
                            <span className="kv-key">{key.replace(/_/g, ' ')}</span>
                            <span className="kv-value">{formatTokens(value as number)}</span>
                          </div>
                        ))}
                    </div>
                  )}
                </div>

                <ContextWindow usage={session.contextUsage} onRefresh={() => void refreshContext().catch(() => {})} />
                <WorktreeCode
                  key={session.localId}
                  localId={session.localId}
                  running={session.running}
                  onCommit={() => onCommit(session.localId)}
                  commitDisabled={Boolean(session.composerAction || session.effortUpdating || session.queuePaused)}
                />

                <div className="panel-section">
                  <div className="panel-section-head">
                    <span>{t('panel.sessionCost')}</span>
                    <button type="button" className="panel-link" onClick={refreshCost} disabled={loadingCost}>
                      {loadingCost ? t('common.loading') : t('common.refresh')}
                    </button>
                  </div>
                  {cost ? <pre className="panel-cost">{formatCostModelNames(cost, models, t)}</pre> : <div className="panel-empty">{t('common.notLoaded')}</div>}
                </div>
        </>

        <div className="panel-section">
                <div className="panel-section-head">
                  <span>{t('panel.mcpServers')}</span>
                </div>
                {(session.init?.mcpServers ?? []).length === 0 && <div className="panel-empty">{t('panel.noMcp')}</div>}
                {(session.init?.mcpServers ?? []).map((server) => (
                  <div key={server.name} className="mcp-row">
                    <span className="mcp-name">{server.name}</span>
                    <Pill tone={server.status === 'connected' ? 'success' : server.status === 'failed' ? 'danger' : 'neutral'}>
                      {server.status}
                    </Pill>
                  </div>
                ))}
        </div>

        <div className="panel-section">
                <div className="panel-section-head">
                  <span>{t('panel.availableTools')}</span>
                  <span className="panel-count">{session.init?.tools.length ?? 0}</span>
                </div>
                <div className="tool-list">
                  {(session.init?.tools ?? []).map((tool) => (
                    <code key={tool} className="tool-chip">
                      {tool}
                    </code>
                  ))}
                </div>
        </div>
      </div>
    </>
  )
}
