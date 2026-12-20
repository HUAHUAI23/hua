/** Compare immutable DOC revisions with the current draft. Adoption is always explicit. */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { DocumentScope } from '@hua/documents/types'
import type { Checkpoint, ScriptView } from '@hua/playbooks/types'
import { mapPlaybookErrorKey } from './domain.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import styles from './playbooks.module.css'

/**
 * @param actions - DOC readers.
 * @param view - Focused PLY snapshot.
 * @returns Current manuscript and its own direct basis check for both columns.
 */
export function useManuscript(actions: PlaybooksActions, view?: ScriptView) {
  const saved = view?.checkpoints.at(-1)
  return useQuery({
    queryKey: ['hua', 'playbooks', 'draft', saved?.documentId, view?.revision, view?.changes],
    enabled: Boolean(saved),
    queryFn: async () => {
      if (!saved) throw new Error('Missing checkpoint')
      const { documentId } = saved
      const [current, history] = await Promise.all([actions.readDraft(documentId), actions.draftHistory(documentId)])
      const basis = current.version === saved.version ? undefined : await actions.draftStaleness(documentId)
      return { current, history, basis }
    },
  })
}

/**
 * @param props - Current checkpoint and the Host operations for this position.
 * @returns Draft reader with version selection, restore and confirmation controls.
 */
export function Manuscript({ actions, view, scope, saved, draft, reload, disabled, t }: {
  actions: PlaybooksActions
  view: ScriptView
  scope: DocumentScope
  draft: ReturnType<typeof useManuscript>
  saved: Checkpoint
  reload: () => void
  disabled: boolean
  t: TranslateFn
}) {
  const { documentId } = saved
  const [selected, select] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const change = view.changes.find(item => item.documentId === documentId)
  const current = draft.data?.current
  const version = current?.version
  const older = draft.data?.history.filter(item => item.version < (version ?? 0))
  const base = version === undefined ? undefined
    : selected ?? (version !== saved.version ? saved.version : older?.[0]?.version)
  const comparison = useQuery({
    queryKey: ['hua', 'playbooks', 'version', documentId, base],
    enabled: base !== undefined,
    queryFn: () => actions.readDraft(documentId, base),
  })
  const retry = () => {
    setFailure(undefined)
    reload()
    void draft.refetch()
    if (base !== undefined) void comparison.refetch()
  }
  const write = async (operation: 'restore' | 'amend') => {
    if (version === undefined) return
    setBusy(true)
    try {
      if (operation === 'restore' && base !== undefined) {
        await actions.restoreDraft(documentId, base, version)
        select(undefined)
      } else if (operation === 'amend') {
        await actions.amend({ ...view.focus, scriptId: view.id, expectedRevision: view.revision }, { documentId, version })
      }
      reload()
      await draft.refetch()
    } catch (error) {
      setFailure(t(operation === 'restore' ? 'restoreError' : mapPlaybookErrorKey(error)))
    } finally {
      setBusy(false)
    }
  }
  const error = failure ?? (draft.isError || comparison.isError ? t('draftError') : undefined)
  const locked = disabled || busy || draft.isFetching || Boolean(error) || Boolean(view.activeRun)
  return <>
    {error && <div role="alert">{error} <button type="button" className={styles.secondaryButton} onClick={retry}>{t('detailReload')}</button></div>}
    {draft.isLoading && <p role="status">{t('detailLoading')}</p>}
    {current && version !== undefined && <>
      <div className={styles.detailHeaderControls}>
        <strong>{formatMessage(t('adoptedDraft'), { version: saved.version })}</strong>
        <button type="button" className={styles.secondaryButton} disabled={busy}
          onClick={() => actions.openDocuments?.(scope, documentId)}>{t(draft.data?.basis?.stale ? 'syncDraft' : 'editDraft')}</button>
      </div>
      {version !== saved.version && <div className={styles.warningBanner}>
        {formatMessage(t('pendingDraft'), { version })}
        <button type="button" className={styles.primaryButton}
          disabled={locked || draft.data?.basis?.stale !== false || !view.actions.includes('amend') || change?.currentVersion !== version}
          onClick={() => { void write('amend') }}>{formatMessage(t('confirmDraft'), { version })}</button>
      </div>}
      {base !== undefined && <div className={styles.detailHeaderControls}>
        <label>{t('compareDraft')} <select className={styles.scopeSelect} value={base} disabled={busy}
          onChange={event => { select(Number(event.target.value)) }}>
          {older?.map(item => <option key={item.version} value={item.version}>v{item.version}</option>)}
        </select></label>
        <button type="button" className={styles.secondaryButton} disabled={locked || !comparison.data}
          onClick={() => { void write('restore') }}>{formatMessage(t('restoreDraft'), { version: base })}</button>
      </div>}
      <div className={styles.manuscripts}>
        {comparison.isLoading && <p role="status">{t('detailLoading')}</p>}
        {[comparison.data, current].map(doc => doc && <article key={doc.version}>
          <strong>{doc.document.title} · v{doc.version}</strong>
          <pre>{doc.content}</pre>
        </article>)}
      </div>
    </>}
  </>
}
