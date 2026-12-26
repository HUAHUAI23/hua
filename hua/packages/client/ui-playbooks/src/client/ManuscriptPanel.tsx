/** 稿件面板：正文编辑、候选稿、版本差异和依据。移植 mina DocumentPanel 的标题栏、放大与收起。 */
import { useCallback, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  IconCloseOutlineRegular, IconFullscreenOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { DocumentPlateEditor, VersionDiffView, type DocumentEditorLabels, type TranslateFn as DocumentCopy } from '@hua/ui-documents/client'
import { Button, Select } from '@hua/ui-kit/client'
import type { Position, ScriptView } from '@hua/playbooks/types'
import { BasisPath } from './BasisPath.tsx'
import { formatMessage, type TranslateFn, writingTokens } from './locales.ts'
import type { StepItem } from './progress.ts'
import type { PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
import type { ManuscriptState } from './useManuscript.ts'
import type { Writing } from './useWriting.ts'
import styles from './workspace.module.css'

/** 面板内的三个视图。 */
export type ManuscriptTab = 'text' | 'versions' | 'basis'

const TABS = [['text', 'tabText'], ['versions', 'tabVersions'], ['basis', 'tabBasis']] as const

function editorLabels(t: DocumentCopy): DocumentEditorLabels {
  return {
    formatting: t('toolbarFormatting'), readOnly: t('toolbarReadOnly'), bold: t('toolbarBold'), italic: t('toolbarItalic'),
    code: t('toolbarCode'), subheading: t('toolbarSubheading'), bulletList: t('toolbarBulletList'),
    orderedList: t('toolbarOrderedList'), quote: t('toolbarQuote'), insert: t('slashInsert'),
    recordCharacter: t('slashRecordChar'), recordSequence: t('slashRecordSeq'), recordEpisode: t('slashRecordEp'),
    recordKindLabels: {
      char: t('recordKindChar'), ep: t('recordKindEp'), seq: t('recordKindSeq'), state: t('recordKindState'), thread: t('recordKindThread'),
    },
  }
}

/** 选择较早的版本与当前稿比较，可恢复为新的修改。 */
function Versions({ actions, manuscript, documentCopy, locked, t }: {
  readonly actions: PlaybooksActions
  readonly manuscript: ManuscriptState
  readonly documentCopy: DocumentCopy
  readonly locked: boolean
  readonly t: TranslateFn
}) {
  const { data, saved } = manuscript
  const [selected, select] = useState<number>()
  const current = data?.current
  const older = data?.history.filter(item => item.version < data.current.version) ?? []
  // 有未确认的修改时，默认与已采用的版本比较。
  const initial = current?.version === saved?.version ? older[0]?.version : saved?.version
  const base = older.some(item => item.version === selected) ? selected : initial
  const comparison = useQuery({
    queryKey: ['hua', 'playbooks', 'version', saved?.documentId, base],
    enabled: saved !== undefined && base !== undefined,
    queryFn: () => {
      if (!saved) throw new Error('Missing checkpoint')
      return actions.readDraft(saved.documentId, base)
    },
  })
  const choose = useCallback((value: string) => { select(Number(value)) }, [])
  const restore = useHandler(() => { if (base !== undefined) void manuscript.restore(base) })
  const retry = useHandler(() => { void comparison.refetch() })
  if (!current || base === undefined) return <p className={styles.empty}>{t('versionsEmpty')}</p>
  return (
    <div className={styles.versions}>
      <div className={styles.toolbar}>
        <Select
          aria-label={t('compareDraft')}
          onChange={choose}
          options={older.map(item => ({
            value: String(item.version),
            label: item.version === saved?.version ? formatMessage(t('adoptedDraft'), { version: item.version }) : `v${String(item.version)}`,
          }))}
          value={String(base)}
        />
        <Button disabled={locked || manuscript.dirty || !comparison.data} onClick={restore}>
          {formatMessage(t('restoreDraft'), { version: base })}
        </Button>
      </div>
      <VersionDiffView
        afterContent={current.content}
        baseVersion={base}
        beforeContent={comparison.data?.content}
        errorMessage={comparison.isError ? t('draftError') : undefined}
        isLoading={comparison.isLoading}
        onRetry={retry}
        t={documentCopy}
        targetVersion={current.version}
      />
    </div>
  )
}

/**
 * @param props - 焦点步骤的稿件、候选稿、当前视图与面板布局操作。
 * @returns 稿件面板。候选稿只读，采用后才可编辑。
 */
export function ManuscriptPanel({
  view, step, actions, manuscript, writing, tab, expanded, locked, documentCopy, navigate, onTab, onOpenDocument, onToggleExpanded, onClose, t,
}: {
  readonly view: ScriptView
  readonly step: StepItem | undefined
  readonly actions: PlaybooksActions
  readonly manuscript: ManuscriptState
  readonly writing: Writing
  readonly tab: ManuscriptTab
  readonly expanded: boolean
  /** 写作或刷新期间不接受写入。 */
  readonly locked: boolean
  readonly documentCopy: DocumentCopy
  readonly navigate: (position: Position | null) => void
  readonly onTab: (tab: ManuscriptTab) => void
  readonly onOpenDocument: () => void
  readonly onToggleExpanded: () => void
  readonly onClose: () => void
  readonly t: TranslateFn
}) {
  const [comparing, setComparing] = useState(false)
  const labels = useMemo(() => editorLabels(documentCopy), [documentCopy])
  const { data, saved, dirty, conflict, failure, text } = manuscript
  const { candidate, usage } = writing
  const adopted = useQuery({
    queryKey: ['hua', 'playbooks', 'version', saved?.documentId, saved?.version],
    enabled: comparing && candidate !== undefined && saved !== undefined,
    queryFn: () => {
      if (!saved) throw new Error('Missing checkpoint')
      return actions.readDraft(saved.documentId, saved.version)
    },
  })
  const retryAdopted = useHandler(() => { void adopted.refetch() })
  const keepMine = useHandler(() => { void manuscript.save(true) })
  const save = useHandler(() => { void manuscript.save() })
  const toggleComparing = useCallback(() => { setComparing(value => !value) }, [])
  const title = step?.title ?? ''
  const version = data?.current.version
  const chip = candidate !== undefined ? t('writingCandidate')
    : dirty ? t('draftUnsaved')
    : version === undefined || !saved ? undefined
    : version === saved.version ? formatMessage(t('adoptedDraft'), { version }) : formatMessage(t('pendingDraft'), { version })

  return (
    <section
      aria-label={t('manuscript')}
      className={styles.manuscript}
      data-testid="manuscript-panel"
      onKeyDown={event => {
        if (event.key === 'Escape' && expanded && !event.defaultPrevented) onToggleExpanded()
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
          event.preventDefault()
          if (!locked) save()
        }
      }}
    >
      <header className={styles.manuscriptHeader}>
        <strong className={styles.manuscriptTitle} title={title}>{title}</strong>
        {chip ? <span className={styles.chip}>{chip}</span> : null}
        <div aria-label={t('manuscriptViews')} className={styles.tabs} role="tablist">
          {TABS.map(([id, label]) => (
            <button
              aria-selected={tab === id}
              className={styles.tab}
              key={id}
              onClick={() => { onTab(id) }}
              role="tab"
              type="button"
            >
              {t(label)}{id === 'basis' && view.changes.length > 0 ? ` · ${String(view.changes.length)}` : ''}
            </button>
          ))}
        </div>
        <button aria-label={t(expanded ? 'manuscriptRestore' : 'manuscriptExpand')} aria-pressed={expanded} className={styles.iconButton}
          onClick={onToggleExpanded} title={t(expanded ? 'manuscriptRestore' : 'manuscriptExpand')} type="button">
          <IconFullscreenOutlineRegular aria-hidden="true" size={16} />
        </button>
        <button aria-label={t('manuscriptClose')} className={styles.iconButton} onClick={onClose} title={t('manuscriptClose')} type="button">
          <IconCloseOutlineRegular aria-hidden="true" size={16} />
        </button>
      </header>

      {failure ? (
        <div className={styles.notice} role="alert">{t(failure)} <Button onClick={manuscript.retry} variant="ghost">{t('retry')}</Button></div>
      ) : null}
      {conflict ? (
        <div className={styles.notice} role="alert">
          <span>{t('draftConflict')}</span>
          <Button disabled={locked} onClick={manuscript.discard}>{t('draftUseLatest')}</Button>
          <Button disabled={locked} onClick={keepMine}>{t('draftKeepMine')}</Button>
        </div>
      ) : null}

      <div className={styles.manuscriptBody} role="tabpanel">
        {tab === 'basis' ? (
          <div className={styles.basis}>
            <BasisPath navigate={navigate} pending={data} t={t} view={view} />
            {usage ? <p className={styles.muted}>{usage.metrics.unpriced
              ? writingTokens(usage.metrics, t)
              : `${t('writingUsage')} · ${usage.amount} ${usage.currency}`}</p> : null}
            {saved ? <Button onClick={onOpenDocument}>{t(data?.basis?.stale ? 'syncDraft' : 'editDraft')}</Button> : null}
          </div>
        ) : tab === 'versions' ? (
          <Versions actions={actions} documentCopy={documentCopy} key={saved?.documentId} locked={locked} manuscript={manuscript} t={t} />
        ) : candidate !== undefined ? (
          comparing && saved ? (
            <VersionDiffView
              afterContent={candidate}
              baseVersion={saved.version}
              beforeContent={adopted.data?.content}
              errorMessage={adopted.isError ? t('draftError') : undefined}
              isLoading={adopted.isLoading}
              onRetry={retryAdopted}
              t={documentCopy}
              targetVersion={saved.version + 1}
            />
          ) : (
            <DocumentPlateEditor ariaLabel={title} content={candidate} format="protocol" key="candidate" labels={labels} readOnly readOnlyHint={t('candidateReadOnly')} />
          )
        ) : data ? (
          <DocumentPlateEditor
            ariaLabel={title}
            content={text}
            format={data.current.document.kind === 'text' ? 'free' : 'protocol'}
            key={data.current.documentId}
            labels={labels}
            onChange={manuscript.edit}
            readOnly={locked}
            readOnlyHint={t('manuscriptLocked')}
          />
        ) : <p className={styles.empty} role="status">{t(manuscript.loading ? 'detailLoading' : 'manuscriptEmpty')}</p>}
      </div>

      {tab === 'text' && (candidate !== undefined ? saved !== undefined : data !== undefined) ? (
        <footer className={styles.manuscriptFooter}>
          {candidate !== undefined ? (
            <Button aria-pressed={comparing} onClick={toggleComparing} variant="ghost">
              {t(comparing ? 'candidateRead' : 'candidateCompare')}
            </Button>
          ) : (
            <>
              <span className={styles.muted}>{formatMessage(t('characters'), { count: text.length })}</span>
              <span className={styles.muted} role="status">{t(dirty ? 'draftUnsavedHint' : 'draftSaved')}</span>
              <Button busy={manuscript.busy && dirty} disabled={!dirty || locked} onClick={save}>{t('draftSave')}</Button>
            </>
          )}
        </footer>
      ) : null}
    </section>
  )
}
