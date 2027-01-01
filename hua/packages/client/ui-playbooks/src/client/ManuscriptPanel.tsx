/** 稿件面板：正文编辑、候选稿、版本差异和依据。移植 mina DocumentPanel 的标题栏、放大与收起。 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  IconChevronLeftOutlineRegular, IconCloseOutlineRegular, IconFullscreenOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { DocumentPlateEditor, VersionDiffView, type TranslateFn as DocumentCopy } from '@hua/ui-documents/client'
import { Button, isSaveShortcut } from '@hua/ui-kit/client'
import type { Position, RunId, ScriptView } from '@hua/playbooks/types'
import { editorLabels } from './editorLabels.ts'
import { RevisionHistory, type RevisionSelection } from './RevisionHistory.tsx'
import { SelectionEditor } from './SelectionEditor.tsx'
import type { SelectionConversation } from './selection.ts'
import { LiveManuscript, UnfinishedManuscript } from './LiveManuscript.tsx'
import { isWriting, type LiveWritingSource, useLiveWriting } from './liveWriting.ts'
import { BasisPath } from './BasisPath.tsx'
import { formatMessage, type TranslateFn, writingTokens } from './locales.ts'
import type { PlaceStore } from './place.ts'
import { samePosition, type StepItem } from './progress.ts'
import type { PlaybooksActions } from './queries.ts'
import { useReadingOffset } from './useReadingOffset.ts'
import { useHandler } from './useHandler.ts'
import type { ManuscriptState } from './useManuscript.ts'
import type { Writing } from './useWriting.ts'
import styles from './workspace.module.css'

/** 面板内的三个视图。 */
export type ManuscriptTab = 'text' | 'versions' | 'basis'

const FONT_SIZES = [12, 13, 14, 16, 18]

const TABS = [['text', 'tabText'], ['versions', 'tabVersions'], ['basis', 'tabBasis']] as const

function CandidateHistory({ view, writing, onTab, t }: Pick<Parameters<typeof ManuscriptPanel>[0], 'view' | 'writing' | 'onTab' | 't'>) {
  const [selected, select] = useState<RunId | 'current'>()
  const versions = view.candidateVersions ?? []
  const current = writing.candidate
  const version = selected === 'current' && current !== undefined ? undefined : versions.find(item => item.runId === selected) ?? versions[0]
  const preview = useQuery({
    queryKey: ['hua', 'playbooks', 'candidate', version?.chainRunId],
    enabled: !!version,
    queryFn: () => version && writing.readCandidate(version.chainRunId),
    retry: false,
  })
  const restore = useHandler(() => {
    if (version) void writing.restoreCandidate(version.runId).then(restored => {
      if (restored) onTab('text')
    })
  })
  const choose = useHandler((event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.currentTarget.value === 'current') select('current')
    else select(versions.find(item => item.runId === event.currentTarget.value)?.runId)
  })
  if (!version && current === undefined) return null
  return (
    <div className={styles.versions}>
      <div className={styles.toolbar}>
        {current !== undefined && (
          <Button aria-pressed={!version} value="current" onClick={choose} variant="ghost">{t('writingCandidate')}</Button>
        )}
        {versions.map((item, index) => (
          <Button aria-pressed={item === version} key={item.runId} value={item.runId} onClick={choose} variant="ghost">
            {formatMessage(t('candidateVersion'), { version: versions.length - index })}
          </Button>
        ))}
      </div>
      {!version ? <pre className={styles.excerpt}>{current}</pre>
        : preview.isError ? <p role="alert">{t('draftError')}</p>
        : preview.isLoading ? <p role="status">{t('detailLoading')}</p>
        : <pre className={styles.excerpt}>{preview.data}</pre>}
      {version && view.activeRun?.state === 'awaiting_checkpoint' && view.revision === version.revision && (
        <div className={styles.toolbar}>
          <Button disabled={writing.busy || writing.candidateEdited || !preview.data} onClick={restore}>
            {t('candidateRestore')}
          </Button>
        </div>
      )}
    </div>
  )
}

/**
 * @param props - 焦点步骤的稿件、候选稿、当前视图与面板布局操作。
 * @returns 稿件面板。正在写时显示逐段出现的正文，停在半途时显示未完成的内容。手改候选随本轮修改意见提交。
 */
export function ManuscriptPanel({
  place, view, step, conversation, actions, manuscript, writing, source, status, tab, expanded, locked, documentCopy, navigate, onTab, openMaterial, onBack, revision, onRevision, scrollOffsets, positionKey, onToggleExpanded, onClose, t,
}: {
  readonly source: LiveWritingSource
  /** 会话被遮住时，进度卡显示在稿件上方。 */
  readonly status: ReactNode
  readonly place: PlaceStore
  readonly conversation: SelectionConversation | undefined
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
  readonly navigate: (position: Position | null, version?: number) => void
  readonly onTab: (tab: ManuscriptTab) => void
  readonly onBack: (() => void) | undefined
  readonly revision: RevisionSelection | undefined
  readonly onRevision: (value: RevisionSelection) => void
  readonly scrollOffsets: Map<string, number>
  readonly positionKey: string
  readonly openMaterial: (id: ScriptView['source']['documentId'], version?: number) => void
  readonly onToggleExpanded: () => void
  readonly onClose: () => void
  readonly t: TranslateFn
}) {
  const [fontSize, setFontSize] = useState(() => {
    const stored = place.read().fontSize
    return stored && FONT_SIZES.includes(stored) ? stored : 13
  })
  const scrollRef = useReadingOffset(scrollOffsets, positionKey + tab)
  const fontIndex = FONT_SIZES.indexOf(fontSize)
  function resize(size: number | undefined) {
    if (!size) return
    place.write({ fontSize: size })
    setFontSize(size)
  }
  const [comparing, setComparing] = useState(false)
  const labels = useMemo(() => editorLabels(documentCopy), [documentCopy])
  const { data, saved, dirty, text } = manuscript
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
  const save = useHandler(() => { void manuscript.save() })
  const syncBasis = useHandler(() => { void manuscript.syncBasis() })
  const editDraft = useHandler(() => { onTab('text') })
  const toggleComparing = useCallback(() => { setComparing(value => !value) }, [])
  const title = step?.title ?? ''
  const passageTitle = [view.title, view.focus.episode && formatMessage(t('episodeNumberLabel'), { episode: view.focus.episode }), title].filter(Boolean).join(' · ')
  const { unfinished } = view
  const [hint, showHint] = useState(() => !place.read().selectionHintSeen)
  useEffect(() => {
    if (!hint) return
    if (tab !== 'text') { showHint(false); return }
    place.write({ selectionHintSeen: true })
    const timer = window.setTimeout(() => { showHint(false) }, 6000)
    return () => { window.clearTimeout(timer) }
  }, [place, hint, tab])
  const run = view.activeRun && samePosition(view.activeRun.position, view.focus) ? view.activeRun : undefined
  const live = useLiveWriting(source, run?.id ?? unfinished?.runId)
  // 写完到取得候选稿之间保留刚写出的正文。
  const liveRun = run && (isWriting(run) || (candidate === undefined && run.state === 'awaiting_checkpoint' && live)) ? run.id : undefined
  const [choice, choose] = useState<{ readonly runId: RunId, readonly open: boolean }>()
  const settled = candidate !== undefined || saved !== undefined
  const showUnfinished = unfinished !== undefined && !liveRun
    && (!settled || (!!status && (choice?.runId === unfinished.runId ? choice.open : live !== undefined)))
  const openUnfinished = useHandler(() => { if (unfinished) choose({ runId: unfinished.runId, open: true }) })
  const leaveUnfinished = useHandler(() => { if (unfinished) choose({ runId: unfinished.runId, open: false }) })
  const version = data?.current.version
  const editingCandidate = candidate !== undefined
  const candidateLocked = locked || !view.actions.includes('adopt')
  const changed = !editingCandidate && !!saved && (dirty || (version !== undefined && version !== saved.version))
  const checkImpact = changed && !view.activeRun
  const impact = useQuery({
    queryKey: ['hua', 'playbooks', 'impact', view.id, view.revision, saved?.id],
    enabled: checkImpact,
    // 放弃候选稿不改变作品修订号，恢复查询时仍需重新核对。
    staleTime: 0,
    queryFn: async () => {
      if (!saved) throw new Error('Missing checkpoint')
      return (await actions.previewReopen({ scriptId: view.id, expectedRevision: view.revision,
        position: view.focus, checkpointId: saved.id, mode: 'continue' })).affected
    },
    retry: false,
  })
  const chip = tab === 'versions' || liveRun || showUnfinished ? undefined
    : candidate !== undefined ? t('writingCandidate')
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
        if (isSaveShortcut(event.nativeEvent)) {
          event.preventDefault()
          if (!event.repeat && !manuscript.editorLocked && !manuscript.busy && !editingCandidate && !showUnfinished && !liveRun) save()
        }
      }}
    >
      <header className={styles.manuscriptHeader}>
        {onBack && <Button className={styles.manuscriptBack} variant="ghost" onClick={onBack}>
          <IconChevronLeftOutlineRegular aria-hidden="true" size={16} />{t('manuscriptBack')}
        </Button>}
        <strong className={styles.manuscriptTitle} title={title}>{title}</strong>
        {chip ? <span className={styles.chip}>{chip}</span> : null}
        <div aria-label={t('manuscriptViews')} className={styles.tabs} role="tablist">
          {TABS.map(([id, label]) => (
            <button
              aria-selected={tab === id}
              className={styles.tab}
              key={id}
              onClick={() => {
                if (id === 'versions' && saved && !manuscript.busy) manuscript.retry()
                onTab(id)
              }}
              role="tab"
              type="button"
            >
              {t(label)}{id === 'basis' && view.changes.length > 0 ? ` · ${String(view.changes.length)}` : ''}
            </button>
          ))}
        </div>
        <div className={styles.fontControls}>
          <button type="button" aria-label={t('fontSmaller')} disabled={fontIndex === 0} onClick={() => { resize(FONT_SIZES[fontIndex - 1]) }}>−</button>
          <button type="button" aria-label={t('fontReset')} title={t('fontReset')} onClick={() => { resize(13) }}>{fontSize}</button>
          <button type="button" aria-label={t('fontLarger')} disabled={fontIndex === FONT_SIZES.length - 1} onClick={() => { resize(FONT_SIZES[fontIndex + 1]) }}>+</button>
        </div>
        <button aria-label={t(expanded ? 'manuscriptRestore' : 'manuscriptExpand')} aria-pressed={expanded} className={styles.iconButton}
          onClick={onToggleExpanded} title={t(expanded ? 'manuscriptRestore' : 'manuscriptExpand')} type="button">
          <IconFullscreenOutlineRegular aria-hidden="true" size={16} />
        </button>
        <button aria-label={t('manuscriptClose')} className={styles.iconButton} onClick={onClose} title={t('manuscriptClose')} type="button">
          <IconCloseOutlineRegular aria-hidden="true" size={16} />
        </button>
      </header>

      {status && (
        <div className={styles.unfinishedStrip}>
          {status}
          {tab === 'text' && unfinished && !liveRun && !showUnfinished
            ? <Button onClick={openUnfinished} variant="ghost">{t('unfinishedView')}</Button> : null}
        </div>
      )}
      {hint && tab === 'text' && <p className={styles.unfinishedStrip} role="status">{t('selectionHint')}</p>}
      {tab === 'text' && liveRun ? <LiveManuscript fontSize={fontSize} key={liveRun} runId={liveRun} source={source} t={t}
        title={passageTitle} place={place} conversation={conversation} />
        : tab === 'text' && unfinished && showUnfinished ? (
        <UnfinishedManuscript key={unfinished.runId} fontSize={fontSize} onLeave={settled ? leaveUnfinished : undefined}
          t={t} title={passageTitle} unfinished={unfinished} place={place} conversation={conversation}
          disabled={locked || unfinished.state === 'unknown'} apply={writing.applyUnfinished} />
      ) : <div
        // 按页签卸载整个阅读区。先移除正文页脚会扩大滚动区，截短靠近文末的阅读位置。
        key={tab}
        className={styles.manuscriptBody}
        ref={tab === 'text' ? undefined : scrollRef}
        style={{ fontSize }}
        role="tabpanel"
      >
        {tab === 'basis' ? (
          <div className={styles.basis}>
            <BasisPath openMaterial={openMaterial} navigate={navigate} pending={data} t={t} view={view} />
            {usage ? <p className={styles.muted}>{usage.metrics.unpriced
              ? writingTokens(usage.metrics, t)
              : `${t('writingUsage')} · ${usage.amount} ${usage.currency}`}</p> : null}
            {saved && !view.activeRun && view.autoWrite?.state !== 'running' && !view.references && (
              <p role="alert">{t('syncUnavailable')} {view.supplements?.filter(item => item.selected && !item.version).map(item => item.title).join(', ')}</p>
            )}
            {manuscript.canSync ? <>
              <p className={styles.muted}>{t('syncDraftHint')}</p>
              {view.references?.map(ref => <span key={ref.documentId}>{ref.title} · v{ref.version}</span>)}
              <Button disabled={locked || manuscript.busy || manuscript.conflict || dirty} onClick={syncBasis}>{t('syncDraft')}</Button>
            </> : saved ? <Button onClick={editDraft}>{t('editDraft')}</Button> : null}
          </div>
        ) : tab === 'versions' ? (
          <>
            {!revision && (candidate !== undefined || view.candidateVersions?.length) ? <CandidateHistory view={view} writing={writing} onTab={onTab} t={t} /> : null}
            {saved || (candidate === undefined && !view.candidateVersions?.length) ? <RevisionHistory selection={revision} onSelect={onRevision} offsets={scrollOffsets} checkpoints={view.checkpoints} actions={actions} documentCopy={documentCopy} locked={locked || !!view.activeRun} manuscript={manuscript} t={t} /> : null}
          </>
        ) : candidate !== undefined && comparing && saved ? (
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
        ) : editingCandidate || data ? (
          <SelectionEditor
            identity={candidate !== undefined ? String(run?.id) : String(data?.current.documentId)}
            title={passageTitle}
            conversation={conversation} place={place} t={t} source={candidate ?? text}
            free={!editingCandidate && data?.current.document.kind === 'text'}
            disabled={editingCandidate ? candidateLocked : manuscript.editorLocked || manuscript.busy || manuscript.conflict}
            apply={editingCandidate ? writing.applySuggestion : manuscript.applySuggestion}>
            <DocumentPlateEditor scrollRef={scrollRef} ariaLabel={title} content={candidate ?? text}
              format={!editingCandidate && data?.current.document.kind === 'text' ? 'free' : 'protocol'}
              key={editingCandidate ? run?.id : data?.current.documentId} labels={labels}
              onChange={editingCandidate ? writing.editCandidate : manuscript.edit}
              readOnly={editingCandidate ? candidateLocked : manuscript.editorLocked} readOnlyHint={t('manuscriptLocked')} />
          </SelectionEditor>
        ) : <p className={styles.empty} role="status">{t(run?.state === 'awaiting_checkpoint' ? 'writingUnavailable' : manuscript.loading ? 'detailLoading' : 'manuscriptEmpty')}</p>}
      </div>}

      {changed && view.activeRun && <div className={styles.notice} role="status">{t('impactDeferred')}</div>}
      {checkImpact && impact.isError &&
        <div className={styles.notice} role="alert">{t('impactFailed')}</div>}
      {checkImpact && impact.data?.length ? (
        <div className={styles.notice} role="status">
          {t('downstream')}
          {impact.data.map(item => <span key={item.documentId}>
            {item.position.episode ? formatMessage(t('episodeNumberLabel'), { episode: item.position.episode }) + ' · ' : ''}
            {item.stepTitle} v{item.version}
          </span>)}
        </div>
      ) : null}
      {tab === 'text' && !liveRun && !showUnfinished && (candidate !== undefined || data !== undefined) ? (
        <footer className={styles.manuscriptFooter}>
          {candidate !== undefined && writing.undoCandidate && <Button disabled={candidateLocked} onClick={writing.undoCandidate}>{t('undoCandidate')}</Button>}
          {candidate !== undefined && writing.redoCandidate && <Button disabled={candidateLocked} onClick={writing.redoCandidate}>{t('redoCandidate')}</Button>}
          {writing.candidateEdited && <Button disabled={candidateLocked || !candidate?.trim()} onClick={writing.keepEditedCandidate} variant="primary">{t('saveCandidate')}</Button>}
          {writing.candidateEdited ? <Button disabled={writing.busy} onClick={writing.resetCandidate} variant="ghost">{t('candidateReset')}</Button> : null}
          {candidate !== undefined ? saved && (
            <Button aria-pressed={comparing} onClick={toggleComparing} variant="ghost">
              {t(comparing ? 'candidateRead' : 'candidateCompare')}
            </Button>
          ) : (
            <>
              <span className={styles.muted}>{formatMessage(t('characters'), { count: text.length })}</span>
              <span className={styles.muted} role="status">{t(!dirty ? 'draftSaved' : view.activeRun ? 'draftLocal' : manuscript.conflict ? 'draftUnsaved' : manuscript.failure ? 'draftSaveFailed' : 'draftUnsavedHint')}</span>
            </>
          )}
        </footer>
      ) : null}
    </section>
  )
}
