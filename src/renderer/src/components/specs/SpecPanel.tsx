import { useCallback, useEffect, useState } from 'react'
import { Check, Circle, Loader2, Play, Plus, Sparkles, Trash2, X } from 'lucide-react'
import type { SpecDetail, SpecFileKind } from '@shared/types'
import { useStore } from '../../store'
import { useT } from '../../i18n'
import { Button, IconButton, Pill } from '../common/Button'
import { MarkdownText } from '../chat/MarkdownText'

export interface SpecPanelProps {
  cwd: string
  /** Send a prompt to a fresh session and switch to it. */
  onRunTask: (prompt: string) => void
}

type Tab = SpecFileKind

export function SpecPanel({ cwd, onRunTask }: SpecPanelProps): React.JSX.Element {
  const t = useT()
  const specs = useStore((s) => s.specs)
  const loading = useStore((s) => s.specsLoading)
  const activeSpecId = useStore((s) => s.activeSpecId)
  const setSpecs = useStore((s) => s.setSpecs)
  const setLoading = useStore((s) => s.setSpecsLoading)
  const setActiveSpec = useStore((s) => s.setActiveSpec)

  const [creating, setCreating] = useState(false)
  const [detail, setDetail] = useState<SpecDetail | null>(null)
  const [tab, setTab] = useState<Tab>('requirements')
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refreshList = useCallback(async () => {
    setLoading(true)
    try {
      setSpecs(await window.claude.listSpecs(cwd))
    } catch {
      setSpecs([])
    } finally {
      setLoading(false)
    }
  }, [cwd, setSpecs, setLoading])

  useEffect(() => {
    void refreshList()
    setDetail(null)
    setActiveSpec(null)
    setCreating(false)
  }, [cwd, refreshList, setActiveSpec])

  useEffect(() => {
    if (!activeSpecId) {
      setDetail(null)
      return
    }
    void (async () => {
      const loaded = await window.claude.getSpec(cwd, activeSpecId)
      setDetail(loaded)
      if (loaded && loaded.phase === 'generated') setTab('tasks')
    })()
  }, [activeSpecId, cwd])

  const generate = async (specId: string): Promise<void> => {
    setGenerating(true)
    setError(null)
    try {
      const next = await window.claude.generateSpecPlan(cwd, specId)
      setDetail(next)
      setTab('tasks')
      await refreshList()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setGenerating(false)
    }
  }

  return (
    <div className="spec-panel">
      <div className="spec-head">
        <span className="spec-title">{t('sidebar.specs')}</span>
        <IconButton label={t('spec.new')} onClick={() => setCreating(true)}>
          <Plus size={14} />
        </IconButton>
      </div>

      {error && (
        <div className="spec-error">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>
            <X size={11} />
          </button>
        </div>
      )}

      {creating ? (
        <NewSpecForm
          cwd={cwd}
          onCancel={() => setCreating(false)}
          onCreated={async (spec) => {
            setCreating(false)
            setActiveSpec(spec.id)
            await refreshList()
          }}
        />
      ) : detail ? (
        <SpecDetailView
          detail={detail}
          tab={tab}
          generating={generating}
          onTab={setTab}
          onChange={setDetail}
          onGenerate={() => void generate(detail.id)}
          onBack={() => {
            setActiveSpec(null)
            void refreshList()
          }}
          onDelete={async () => {
            await window.claude.deleteSpec(cwd, detail.id)
            setActiveSpec(null)
            await refreshList()
          }}
          onRunTask={onRunTask}
          cwd={cwd}
        />
      ) : (
        <>
          <div className="spec-list">
            {specs.map((spec) => (
              <button
                key={spec.id}
                type="button"
                className="spec-item"
                onClick={() => setActiveSpec(spec.id)}
              >
                <span className="spec-item-main">
                  <span className="spec-item-title">{spec.title}</span>
                  <span className="spec-item-meta">
                    {spec.phase === 'generated'
                      ? t('spec.progress', { done: spec.done, total: spec.total })
                      : t('spec.phase.draft')}
                  </span>
                </span>
                {spec.total > 0 && (
                  <span className="spec-item-bar">
                    <span
                      className="spec-item-bar-fill"
                      style={{ width: `${(spec.done / spec.total) * 100}%` }}
                    />
                  </span>
                )}
              </button>
            ))}
            {specs.length === 0 && !loading && (
              <div className="spec-empty">
                <Sparkles size={16} />
                <p className="spec-empty-title">{t('spec.empty')}</p>
                <p className="spec-empty-hint">{t('spec.emptyHint')}</p>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function NewSpecForm({
  cwd,
  onCancel,
  onCreated
}: {
  cwd: string
  onCancel: () => void
  onCreated: (spec: SpecDetail) => void
}): React.JSX.Element {
  const t = useT()
  const [title, setTitle] = useState('')
  const [requirement, setRequirement] = useState('')
  const [busy, setBusy] = useState(false)

  const create = async (): Promise<void> => {
    if (!title.trim() || !requirement.trim() || busy) return
    setBusy(true)
    try {
      const spec = await window.claude.createSpec({ cwd, title: title.trim(), requirement })
      onCreated(spec)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="spec-form">
      <input
        className="spec-input"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={t('spec.titlePlaceholder')}
        autoFocus
      />
      <textarea
        className="spec-textarea"
        value={requirement}
        onChange={(e) => setRequirement(e.target.value)}
        placeholder={t('spec.requirementPlaceholder')}
        rows={7}
      />
      <div className="spec-form-actions">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" size="sm" onClick={() => void create()} disabled={busy || !title.trim() || !requirement.trim()}>
          {t('spec.create')}
        </Button>
      </div>
    </div>
  )
}

function SpecDetailView({
  detail,
  tab,
  generating,
  cwd,
  onTab,
  onChange,
  onGenerate,
  onBack,
  onDelete,
  onRunTask
}: {
  detail: SpecDetail
  tab: Tab
  generating: boolean
  cwd: string
  onTab: (tab: Tab) => void
  onChange: (detail: SpecDetail) => void
  onGenerate: () => void
  onBack: () => void
  onDelete: () => void
  onRunTask: (prompt: string) => void
}): React.JSX.Element {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)

  const content =
    tab === 'requirements' ? detail.requirementsMd : tab === 'design' ? detail.designMd : detail.tasksMd

  const startEdit = (): void => {
    setDraft(content ?? '')
    setEditing(true)
  }

  const save = async (): Promise<void> => {
    const next = await window.claude.saveSpecFile(cwd, detail.id, tab, draft)
    onChange(next)
    setEditing(false)
  }

  const runTask = async (taskId: string): Promise<void> => {
    const prompt = await window.claude.specTaskPrompt(cwd, detail.id, taskId)
    onRunTask(prompt)
  }

  return (
    <>
      <div className="spec-detail-head">
        <button type="button" className="spec-back" onClick={onBack}>
          ‹ {t('sidebar.specs')}
        </button>
        <Pill tone={detail.phase === 'generated' ? 'success' : 'neutral'}>
          {detail.phase === 'generated' ? t('spec.phase.generated') : t('spec.phase.draft')}
        </Pill>
      </div>
      <h3 className="spec-detail-title">{detail.title}</h3>

      {detail.phase === 'draft' || generating ? (
        <div className="spec-generate">
          {generating ? (
            <>
              <div className="spec-generating">
                <Loader2 size={15} className="spin" />
                <span>{t('spec.generating')}</span>
              </div>
              <p className="spec-generate-hint">{t('spec.generatingHint')}</p>
            </>
          ) : (
            <>
              <p className="spec-generate-hint">{t('spec.emptyHint')}</p>
              <Button variant="primary" size="sm" onClick={onGenerate}>
                <Sparkles size={13} /> {t('spec.generate')}
              </Button>
            </>
          )}
          <div className="spec-detail-foot">
            <button type="button" className="spec-danger-link" onClick={() => setConfirmDelete(true)}>
              {t('spec.delete')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="spec-tabs">
            {(['requirements', 'design', 'tasks'] as const).map((name) => (
              <button
                key={name}
                type="button"
                className={`spec-tab ${tab === name ? 'is-active' : ''}`}
                onClick={() => {
                  setEditing(false)
                  onTab(name)
                }}
              >
                {t(`spec.tab.${name}`)}
              </button>
            ))}
          </div>

          <div className="spec-body">
            {tab === 'tasks' && !editing ? (
              <div className="spec-tasks">
                {detail.tasks.map((task) => (
                  <div key={task.id} className={`spec-task ${task.done ? 'is-done' : ''}`}>
                    <button
                      type="button"
                      className="spec-task-check"
                      aria-label="toggle"
                      onClick={async () => {
                        onChange(await window.claude.toggleSpecTask(cwd, detail.id, task.line))
                      }}
                    >
                      {task.done ? <Check size={12} /> : <Circle size={11} />}
                    </button>
                    <div className="spec-task-body">
                      <span className="spec-task-title">{task.title}</span>
                      {task.details.length > 0 && (
                        <ul className="spec-task-details">
                          {task.details.map((line, i) => (
                            <li key={i}>{line}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <button
                      type="button"
                      className="spec-task-run"
                      title={t('spec.runInNewSession')}
                      onClick={() => void runTask(task.id)}
                    >
                      <Play size={11} />
                    </button>
                  </div>
                ))}
                {detail.tasks.length === 0 && (
                  <p className="spec-generate-hint">tasks.md 里没有找到任务清单。</p>
                )}
                <div className="spec-task-summary">
                  {t('spec.progress', { done: detail.done, total: detail.total })}
                </div>
              </div>
            ) : editing ? (
              <div className="spec-editor">
                <textarea
                  className="spec-textarea spec-textarea--code"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  spellCheck={false}
                />
                <div className="spec-form-actions">
                  <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                    {t('common.cancel')}
                  </Button>
                  <Button variant="primary" size="sm" onClick={() => void save()}>
                    {t('spec.save')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="spec-doc">
                <MarkdownText text={content ?? ''} />
              </div>
            )}
          </div>

          <div className="spec-detail-foot">
            {!editing && (
              <button type="button" className="spec-edit-link" onClick={startEdit}>
                {t('spec.edit')}
              </button>
            )}
            <button type="button" className="spec-danger-link" onClick={() => setConfirmDelete(true)}>
              {t('spec.delete')}
            </button>
          </div>
        </>
      )}

      {confirmDelete && (
        <div className="modal-backdrop">
          <div className="modal confirm-modal" role="dialog" aria-modal="true">
            <header className="modal-head">
              <Trash2 size={16} className="modal-icon--danger" />
              <div className="modal-title">{t('spec.delete.title', { name: detail.title })}</div>
            </header>
            <div className="modal-body">
              <p className="confirm-body">{t('spec.delete.body')}</p>
            </div>
            <footer className="modal-foot">
              <div className="modal-foot-left" />
              <div className="modal-foot-right">
                <Button variant="secondary" autoFocus onClick={() => setConfirmDelete(false)}>
                  {t('common.cancel')}
                </Button>
                <Button variant="danger" onClick={onDelete}>
                  {t('common.delete')}
                </Button>
              </div>
            </footer>
          </div>
        </div>
      )}
    </>
  )
}

