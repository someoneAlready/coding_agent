import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react'
import type { ContextUsage, ContextUsageCategory } from '@shared/types'
import { useT, type Translate } from '../../i18n'
import { compactContextTokens, CONTEXT_CATEGORY_LABELS, getContextWindow } from '../../lib/contextWindow'
import { IconButton } from '../common/Button'

function categoryLabel(t: Translate, row: Pick<ContextUsageCategory, 'id' | 'name'>): string {
  return Object.hasOwn(CONTEXT_CATEGORY_LABELS, row.id)
    ? t(CONTEXT_CATEGORY_LABELS[row.id as keyof typeof CONTEXT_CATEGORY_LABELS])
    : row.name
}

export function ContextWindow({ usage, onRefresh }: { usage: ContextUsage | null; onRefresh: () => void }): React.JSX.Element {
  const t = useT()
  const context = usage ? getContextWindow(usage) : null
  const mcpTools = usage?.mcpTools ?? []
  const mcpRows = context?.rows.filter(({ id }) => id === 'mcp_tools' || id === 'mcp_tools_deferred') ?? []
  const mcpTokens = mcpRows.length
    ? mcpRows.reduce((sum, { tokens }) => sum + tokens, 0)
    : mcpTools.reduce((sum, { tokens }) => sum + tokens, 0)

  return (
    <details className="panel-section context-window" open>
      <summary className="context-window-header">
        <span>{t('panel.contextWindow')}</span>
        {context && (
          <span className="context-window-total">
            {compactContextTokens(context.used)}
            {context.limit ? ` / ${compactContextTokens(context.limit)}` : ''}
            {context.percent != null ? ` (${context.percent}%)` : ''}
          </span>
        )}
        <ChevronDown size={13} className="context-window-chevron" aria-hidden="true" />
      </summary>
      {context ? (
        <>
          {context.segments.length > 0 && (
            <div className="context-window-bar" aria-hidden="true">
              {context.segments.map((part, index) => {
                const name = categoryLabel(t, { id: part.id, name: context.rows.find((row) => row.id === part.id)?.name ?? t('panel.contextWindow') })
                return <span key={`${part.id}:${index}`} className={`context-segment context-${part.kind}`} data-category={part.id}
                  style={{ flexBasis: `${part.width}%` }} title={`${name} · ${part.tokens.toLocaleString()}`} />
              })}
            </div>
          )}
          <table className="context-window-table" aria-label={t('panel.contextBreakdown')}>
            <tbody>
              {context.rows.map((row, index) => (
                <tr key={`${row.id}:${index}`}>
                  <th scope="row">
                    <span className={`context-swatch context-${row.kind}`} data-category={row.id} aria-hidden="true" />
                    {categoryLabel(t, row)}
                  </th>
                  <td title={row.tokens.toLocaleString()}>{compactContextTokens(row.tokens)}</td>
                  <td>{context.limit ? `${(Math.round(row.tokens * 1000 / context.limit) / 10).toFixed(1)}%` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {(mcpTools.length > 0 || mcpRows.length > 0) && (
            <details className="context-mcp">
              <summary>
                <span className="context-mcp-name"><ChevronRight size={13} aria-hidden="true" />{t('panel.context.mcpTools')}</span>
                <span title={mcpTokens.toLocaleString()}>{compactContextTokens(mcpTokens)}</span>
                <span title={t('panel.context.toolCount')}>{usage?.mcpTools ? mcpTools.length : '—'}</span>
              </summary>
              {mcpTools.length > 0 ? (
                <ul className="context-mcp-list">
                  {mcpTools.map((tool, index) => (
                    <li key={`${tool.serverName ?? ''}:${tool.name}:${index}`}>
                      <span title={tool.name}>{tool.name}</span>
                      <span title={tool.tokens.toLocaleString()}>{compactContextTokens(tool.tokens)}</span>
                    </li>
                  ))}
                </ul>
              ) : <div className="panel-empty">{t('common.notLoaded')}</div>}
            </details>
          )}
        </>
      ) : <div className="panel-empty">{t('common.notLoaded')}</div>}
      <div className="context-window-footer">
        <IconButton label={t('common.refresh')} onClick={onRefresh}><RefreshCw size={12} /></IconButton>
      </div>
    </details>
  )
}
