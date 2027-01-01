/** 打开的作品：顶栏阶段导航、步骤条、会话与稿件分栏、底部主操作。结构移植自 mina ScriptWorkbenchPage。 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconChevronLeftOutlineRegular, IconCloseOutlineRegular, IconWarningOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DocumentId, DocumentScope } from '@hua/documents/types'
import type { TranslateFn as DocumentCopy } from '@hua/ui-documents/client'
import { HandoffDialog, type Destinations } from './HandoffDialog.tsx'
import { WorkExportButton } from './WorkExportButton.tsx'
import { Button } from '@hua/ui-kit/client'
import { PlaybookScriptSync } from '@hua/playbooks/sync'
import type { Position, ScriptId, ScriptView } from '@hua/playbooks/types'
import { PassageDock, useConversationTarget, WRITING_CONVERSATION, type ConversationDock } from './conversationDock.tsx'
import { extractPlaybookErrorCode, isSamePlaybookScope, mapPlaybookErrorKey } from './domain.ts'
import { EpisodeScopePicker } from './EpisodeScopePicker.tsx'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { RevisionSelection } from './RevisionHistory.tsx'
import { ManuscriptPanel, type ManuscriptTab } from './ManuscriptPanel.tsx'
import { RerunDialog, type RerunOptions } from './RerunDialog.tsx'
import { CheckpointDialog } from './CheckpointDialog.tsx'
import { MaterialEntries } from './MaterialsDialog.tsx'
import type { PlaceStore } from './place.ts'
import { primaryAction, samePosition, stepItems } from './progress.ts'
import { useWritingModels, type PlaybookNavigateTarget, type PlaybooksActions } from './queries.ts'
import { StageActionBar } from './StageActionBar.tsx'
import { StageRunNotices } from './StageRunNotices.tsx'
import { DraftUpdates } from './DraftUpdates.tsx'
import { StepRail } from './StepRail.tsx'
import { isWriting, useLiveWritingSource } from './liveWriting.ts'
import { useHandler } from './useHandler.ts'
import { useNarrow } from './useNarrow.ts'
import { useManuscript } from './useManuscript.ts'
import { useWriting } from './useWriting.ts'
import { ScriptOutputsCard } from './ScriptOutputsCard.tsx'
import { WorkspaceSplit } from './WorkspaceSplit.tsx'
import { EpisodeActions, EpisodeGate } from './WorkActions.tsx'
import { WritingChanges, WritingResults, recoverWriting, rememberWriting } from './WritingPresentation.tsx'
import { WritingCard } from './WritingCard.tsx'
import styles from './workspace.module.css'

/** Props for `ScriptDetailShell`. */
export interface ScriptDetailShellProps {
  /** 已接通的作品会话。 */
  readonly sessionId?: SessionId | undefined
  readonly destinations?: Destinations | undefined
  /** 会话未接通时的说明。 */
  readonly sessionNotice?: string | undefined
  readonly actions: PlaybooksActions
  /** 本机记住的面板布局与未保存修改。 */
  readonly place: PlaceStore
  readonly scope: DocumentScope
  readonly scriptId: ScriptId
  readonly request?: PlaybookNavigateTarget | undefined
  readonly initialFocus?: Position | undefined
  readonly initialTitle?: string | undefined
  readonly initialView?: ScriptView | undefined
  /** 画布主会话。始终挂载，切换步骤或放大稿件不重建。 */
  readonly conversation: ReactNode
  readonly dock?: ConversationDock | undefined
  readonly onBackToList: () => void
  /** 位置或标题变化时通知，供下次打开恢复。 */
  readonly onPlace?: ((title: string, position: Position) => void) | undefined
  /** 作品已不存在。 */
  readonly onMissing?: (() => void) | undefined
  readonly t: TranslateFn
  readonly documentCopy: DocumentCopy
}

/** 工作区窄于此宽度时稿件覆盖会话，与样式中的容器查询一致。 */
const NARROW_WIDTH = 640

/** 断线后首次重新订阅的延迟，之后逐次加倍。 */
const RECONNECT_DELAY_MS = 1000

/** 顶栏的阶段分段按钮。 */
function StageNav({ view, focus, onSelect, t }: {
  readonly view: ScriptView
  readonly focus: Position
  readonly onSelect: (position: Position) => void
  readonly t: TranslateFn
}) {
  const done = view.stages.filter(stage => stage.completed === stage.total).length
  return (
    <>
      <nav aria-label={t('stageNav')} className={styles.stages}>
        {view.stages.map(stage => {
          const current = stage.stageId === focus.stageId
          const state = stage.redo ? 'redo' : stage.locked ? 'locked' : 'open'
          return (
            <button
              aria-current={current ? 'step' : undefined}
              className={styles.stage}
              data-stage-state={state}
              disabled={stage.locked && !current}
              key={stage.stageId}
              onClick={() => { if (!current) onSelect(stage.resume) }}
              title={state === 'open' ? undefined : t(state === 'redo' ? 'stageRedoHint' : 'stageLockedHint')}
              type="button"
            >
              {view.method.stages.find(item => item.id === stage.stageId)?.title ?? stage.stageId}
              {stage.redo ? <span className={styles.stageFlag}>{t('stepRedo')}</span> : null}
            </button>
          )
        })}
      </nav>
      <span className={styles.stageCount}>{done} / {view.stages.length}</span>
    </>
  )
}

/**
 * 一个作品只保留一个订阅，切换步骤时重新读取对应位置。
 * @param props - 作品、会话、初始位置和导航回调。
 * @returns 作品工作区。
 */
export function ScriptDetailShell({
  actions, place, destinations, sessionId, sessionNotice, scope, scriptId, request, initialFocus, initialTitle, initialView, conversation, dock,
  onBackToList, onPlace, onMissing, t, documentCopy,
}: ScriptDetailShellProps) {
  const [focus, setFocus] = useState<Position | undefined>(initialFocus ?? initialView?.focus)
  const [syncedView, setSyncedView] = useState<ScriptView | undefined>(initialView)
  const [syncError, setSyncError] = useState<unknown>(undefined)
  const syncErrorRef = useRef<unknown>(undefined)
  const lastFocus = useRef(focus)
  const [panel, setPanel] = useState(() => {
    const { width, closed } = place.read().panel
    return { width, closed: Object.hasOwn(closed, scriptId) }
  })
  const [dismissed, setDismissed] = useState<string>()
  const [expanded, setExpanded] = useState(false)
  const [rerun, setRerun] = useState<RerunOptions>()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [tab, setTab] = useState<ManuscriptTab>('text')
  const [scrollOffsets, setScrollOffsets] = useState(() => new Map<string, number>())
  const [trail, setTrail] = useState<readonly {
    position: Position
    episodeKey: number | undefined
    tab: ManuscriptTab
    revision: RevisionSelection | undefined
    offsets: Map<string, number>
  }[]>([])
  const [revision, setRevision] = useState<RevisionSelection>()
  const [contextError, setContextError] = useState(false)
  const [handoffOpen, setHandoffOpen] = useState(false)
  const [workspace, setWorkspace] = useState<HTMLDivElement | null>(null)
  const narrow = useNarrow(workspace, NARROW_WIDTH)
  const savePanel = (next: typeof panel) => {
    setPanel(next)
    const { [scriptId]: _previous, ...others } = place.read().panel.closed
    const closed = next.closed ? { ...others, [scriptId]: view?.activeRun?.id ?? '' } : others
    place.write({ panel: { width: next.width, closed } })
  }
  const openPanel = useHandler(() => { savePanel({ ...panel, closed: false }) })
  const target = useConversationTarget(dock)

  const currentView = useRef(initialView)
  const lastTurn = useHandler(() => sessionId
    ? actions.selectionConversation?.(sessionId)?.chat.getSnapshot()?.navigation.items().at(-1)?.turn : undefined)
  const sync = useMemo(() => new PlaybookScriptSync({
    transport: {
      read: async (id, position) => {
        try {
          return await actions.readScript(id, position)
        } catch (error) {
          // 其他入口确认或删除分集后，保存的位置可能已不存在。
          if (!position || extractPlaybookErrorCode(error) !== 'HUA_PLY_INVALID_POSITION') throw error
          return actions.readScript(id)
        }
      },
      watch: (request, signal) => actions.watchScript
        ? actions.watchScript(request, signal)
        : (async function* () {})(),
    },
    scope,
    scriptId,
    ...(focus ? { focus } : {}),
    ...(actions.watchScript && { reconnectDelayMs: RECONNECT_DELAY_MS }),
    onFrame: frame => {
      if (frame.kind === 'run' && frame.event.scriptId === scriptId) rememberWriting(place, frame.event, currentView.current, lastTurn())
    },
    onView: view => {
      currentView.current = view
      recoverWriting(place, view, lastTurn())
      if (view.activeRun) rememberWriting(place, view.activeRun, view, lastTurn())
      setSyncedView(view)
      const requested = lastFocus.current
      setFocus(previous => {
        if (!previous) return view.focus
        if (samePosition(previous, requested) && !samePosition(requested, view.focus)) return view.focus
        return previous
      })
      syncErrorRef.current = undefined
      setSyncError(undefined)
    },
    onError: error => {
      syncErrorRef.current = error
      setSyncError(error)
    },
  }), [actions, place, scope, scriptId])

  useEffect(() => {
    setSyncedView(initialView?.id === scriptId ? initialView : undefined)
    syncErrorRef.current = undefined
    setSyncError(undefined)
  }, [initialView, scriptId])

  useEffect(() => {
    setFocus(initialFocus ?? (initialView?.id === scriptId ? initialView.focus : undefined))
  }, [initialFocus, initialView, scriptId])

  useEffect(() => {
    lastFocus.current = focus
    let disposed = false
    void sync.start().catch((error: unknown) => {
      if (!disposed && syncErrorRef.current === undefined) {
        syncErrorRef.current = error
        setSyncError(error)
      }
    })
    return () => {
      disposed = true
      sync.dispose()
    }
  }, [sync])

  useEffect(() => {
    if (samePosition(lastFocus.current, focus)) return
    lastFocus.current = focus
    syncErrorRef.current = undefined
    setSyncError(undefined)
    void sync.select(focus ? { focus } : {}).catch(setSyncError)
  }, [focus, sync])

  const view = syncedView?.id === scriptId ? syncedView : initialView?.id === scriptId ? initialView : undefined
  const pending = !view || (focus !== undefined && !samePosition(view.focus, focus))
  const displayTitle = view?.title ?? initialTitle ?? ''
  const activeFocus = focus ?? view?.focus

  const reload = useCallback(() => {
    syncErrorRef.current = undefined
    setSyncError(undefined)
    void sync.refresh().catch(setSyncError)
  }, [sync])
  useEffect(() => actions.onDocumentUpdate?.(reload), [actions, reload])

  useEffect(() => {
    if (view && !pending) onPlace?.(view.title, view.focus)
  }, [onPlace, pending, view])

  const missing = !view && extractPlaybookErrorCode(syncError) === 'HUA_PLY_NOT_FOUND'
  useEffect(() => { if (missing) onMissing?.() }, [missing, onMissing])

  const [unavailable, setUnavailable] = useState(false)
  const editDocument = useHandler((id: ScriptView['source']['documentId'], version?: number) => {
    setUnavailable(false)
    void actions.openDocuments?.(scriptId, id, version).then(ok => { setUnavailable(!ok) }, () => { setUnavailable(true) })
  })
  // 写作途中去看别处的稿件后，不再随后续分集切换，直到回到正在写的位置。
  const away = useRef(false)
  const navigate = useCallback((position: Position | null, keepTrail = false) => {
    if (!position) {
      if (view) editDocument(view.source.documentId)
      return
    }
    if (!keepTrail) setTrail([])
    setUnavailable(false)
    if (view && isWriting(view.activeRun)) away.current = !samePosition(view.activeRun.position, position)
    setTab('text')
    setRevision(undefined)
    setHandoffOpen(false)
    setFocus(position)
  }, [editDocument, view])

  const failed = syncError !== undefined
  const focused = pending ? undefined : view
  const autoRunning = view?.autoWrite?.state === 'running'
  const writing = useWriting({ actions, place, sessionId, view: focused, reload, navigate })
  const manuscript = useManuscript({ actions, place, view: focused, reload, paused: pending || failed || writing.busy || autoRunning
    || (!!focused?.activeRun && samePosition(focused.activeRun.position, focused.focus)) })

  // 助手在会话中开始写另一步时跟随过去，未保存的修改留在原步骤。
  const activeRun = view?.activeRun ?? undefined
  const followed = useRef<{ readonly run: string | undefined }>(undefined)
  const live = useLiveWritingSource(actions, scriptId)
  useEffect(() => {
    if (!view) return
    const previous = followed.current
    followed.current = { run: activeRun?.id }
    if (!activeRun) return
    const here = samePosition(activeRun.position, lastFocus.current)
    if (here) away.current = false
    if (away.current) return
    // 写作开始时展开稿件，写作途中收起后保持收起。
    if (isWriting(activeRun) && previous?.run !== activeRun.id && place.read().panel.closed[scriptId] !== activeRun.id) {
      setTab('text')
      openPanel()
    }
    if (previous && previous.run !== activeRun.id && !here && !historyOpen) setFocus(activeRun.position)
  }, [activeRun, historyOpen, view])

  const steps = view ? stepItems(view, activeFocus) : []
  const step = steps.find(item => item.current)
  const stage = view?.method.stages.find(item => item.id === activeFocus?.stageId)
  const stepModel = stage?.steps.find(item => item.id === activeFocus?.stepId)?.model
  const models = useWritingModels(actions, stepModel ? focused?.scope : undefined)
  const availableModel = stepModel && models.data?.find(item =>
    item.provider === stepModel.provider && item.model === stepModel.model)
  const missingModel = stepModel && models.data && !availableModel
  // 删集后显示集号前移，稿件和历史仍按永久集键定位。
  const positionKey = JSON.stringify([
    activeFocus?.stageId, activeFocus?.stepId, activeFocus?.episode ? view?.episodeKeys[activeFocus.episode - 1] : null,
  ])
  const [passageHint, setHint] = useState<string>()
  const [fallback, setFallback] = useState<HTMLDivElement | null>(null)
  const passageDock = useMemo(() => ({ target, fallback, setHint }), [target, fallback])
  const placeholder = passageHint ?? (step && formatMessage(t(
    isWriting(activeRun) ? 'requestWriting'
      : step.status === 'review' || step.status === 'done' || step.status === 'redo' ? 'requestRewrite' : 'requestWrite',
  ), { step: step.title }))
  useLayoutEffect(() => {
    if (sessionId && target && placeholder) return actions.showPlaceholder?.(sessionId, placeholder)
  }, [actions, sessionId, target, placeholder])

  const candidateRunId = step?.status === 'review' ? focused?.activeRun?.id : undefined
  const canResume = focused?.unfinished?.continuable && !manuscript.dirty && !manuscript.busy && !writing.candidateEdited
    && (focused.actions.includes('estimate') || (candidateRunId && focused.actions.includes('adopt')))
  const candidateText = candidateRunId && writing.candidateEdited ? writing.candidate : undefined
  useEffect(() => {
    setContextError(false)
    const { followWriting } = actions
    if (!followWriting || !sessionId || !focused || !stage || !step || failed || !isSamePlaybookScope(focused.scope, scope)) return
    const controller = new AbortController()
    const { signal } = controller
    const follow = async () => {
      const frames = followWriting(sessionId, {
        scriptId: focused.id, title: focused.title, expectedRevision: focused.revision,
        position: focused.focus, stage: stage.title, step: step.title,
        ...(candidateRunId && { candidateRunId }),
        ...(candidateText !== undefined && { candidateText }),
        ...(isWriting(focused.activeRun) ? { writing: {
          runId: focused.activeRun.id, position: focused.activeRun.position,
          ...(focused.activeRun.progress?.candidateRunId && { candidateRunId: focused.activeRun.progress.candidateRunId }),
        } } : canResume && { unfinishedRunId: focused.unfinished.runId }),
        ...(focused.autoWrite && {
          autoWrite: {
            autoWriteId: focused.autoWrite.id,
            stageId: focused.autoWrite.stageId,
            fromEpisode: focused.autoWrite.fromEpisode,
            toEpisode: focused.autoWrite.toEpisode,
            state: focused.autoWrite.state,
            ...(focused.autoWrite.pauseReason && { pauseReason: focused.autoWrite.pauseReason }),
            position: focused.autoWrite.position,
          },
        }),
      }, signal)
      for await (const ready of frames) {
        if (!signal.aborted) setContextError(!ready)
      }
    }
    const closed = () => { if (!signal.aborted) setContextError(true) }
    void follow().then(closed, closed)
    return () => { controller.abort() }
  }, [actions, sessionId, focused, stage, step?.title, candidateRunId, candidateText, canResume, failed, scope])
  const connected = sessionId !== undefined
  const hasManuscript = manuscript.saved !== undefined || writing.candidate !== undefined || focused?.unfinished !== undefined
    || (activeRun !== undefined && samePosition(activeRun.position, activeFocus)
      && (isWriting(activeRun) || (activeRun.state === 'awaiting_checkpoint' && !writing.disconnected)))
  // 读取下一个位置期间保持分栏，避免会话宽度来回跳动。
  const [split, setSplit] = useState(false)
  if (focused && split !== hasManuscript) setSplit(hasManuscript)
  const updating = pending || failed || writing.busy || manuscript.busy || autoRunning
  const locked = updating || activeRun !== undefined
  const followAutoWrite = useHandler(() => { away.current = false })
  const action = focused && primaryAction(
    manuscript.dirty && !activeRun && (step?.status === 'done' || step?.status === 'redo')
      ? { ...focused, actions: [...focused.actions, 'amend'] } : focused,
    { candidate: writing.candidate !== undefined, draftStale: manuscript.needsSync },
  )

  const openManuscript = useHandler((position: Position, reveal = true) => {
    navigate(position)
    if (reveal) openPanel()
  })
  const jump = useHandler((position: Position, version?: number) => {
    if (focused && !samePosition(focused.focus, position)) {
      const { focus, episodeKeys } = focused
      const episodeKey = focus.episode === null ? undefined : episodeKeys[focus.episode - 1]
      const current = manuscript.data?.current.version
      const selected = revision ?? (tab === 'versions' && current ? { version: current, mode: 'diff' as const } : undefined)
      setTrail(previous => [...previous, { position: focus, episodeKey, tab, revision: selected, offsets: scrollOffsets }])
    }
    navigate(position, true)
    openPanel()
    setScrollOffsets(new Map())
    if (version !== undefined) {
      setRevision({ version, mode: 'full' })
      setTab('versions')
    }
  })
  const back = useHandler(() => {
    const previous = trail.at(-1)
    if (!previous || !focused) return
    const episode = previous.episodeKey === undefined ? null : focused.episodeKeys.indexOf(previous.episodeKey) + 1
    setTrail(trail.slice(0, -1))
    if (episode === 0) { setUnavailable(true); return }
    navigate({ ...previous.position, episode }, true)
    setTab(previous.tab)
    setRevision(previous.revision)
    setScrollOffsets(previous.offsets)
  })
  const followLink = useHandler((position: Position | null, version?: number) => {
    if (position) jump(position, version)
    else navigate(null)
  })
  useEffect(() => {
    if (request?.position) jump(request.position, request.document?.version)
  }, [request, jump])
  const selectTab = useHandler((next: ManuscriptTab) => {
    setTab(next)
    if (next !== 'versions') setRevision(undefined)
  })
  const closePanel = useHandler(() => {
    setExpanded(false)
    savePanel({ ...panel, closed: true })
  })
  const resizePanel = useHandler((width: number) => { savePanel({ ...panel, width }) })
  const toggleExpanded = useCallback(() => { setExpanded(value => !value) }, [])
  const hasDraft = useCallback((id: DocumentId) => place.read().drafts[id] !== undefined, [place])
  const showHistory = useHandler(() => { setHistoryOpen(true) })
  const closeHistory = useHandler(() => { setHistoryOpen(false) })
  const reopened = useHandler((next: ScriptView) => {
    setHistoryOpen(false)
    setSyncedView(next)
    openManuscript(next.focus)
    reload()
  })
  const selectEpisode = useHandler((episode: number) => {
    if (!stage) return
    const current = stage.steps.find(item => item.id === activeFocus?.stepId)
    const next = current?.scope === 'episode' ? current : stage.steps.find(item => item.scope === 'episode')
    if (next) navigate({ stageId: stage.id, stepId: next.id, episode })
  })
  const enterEpisodes = useHandler((next: ScriptView) => {
    setSyncedView(next)
    navigate(next.focus)
  })
  const updateEpisodes = useHandler((next: ScriptView, removed?: number) => {
    const episode = activeFocus?.episode
    if (activeFocus && episode && ((removed && removed < episode) || episode > next.episodes.length)) {
      navigate({ ...activeFocus, episode: Math.min(removed ? episode - 1 : episode, next.episodes.length) })
    } else reload()
  })
  const write = async () => {
    const draft = passageHint ? undefined : target?.takeDraft?.()
    if (await writing.write(draft?.text || undefined)) draft?.clear()
  }
  const pendingReferences = focused?.references?.some(ref => ref.position && ref.pendingVersion)
  const needsChoice = focused?.referencesConfirmed === false || (!focused?.referencesConfirmed && pendingReferences)
  const openRerun = useHandler((options: RerunOptions = {}) => { writing.dismiss(); setRerun(options) })
  const closeRerun = useHandler(() => { setRerun(undefined) })
  const send = useHandler(() => {
    if (pendingReferences || needsChoice) openRerun({ draft: passageHint ? undefined : target?.takeDraft?.() })
    else void write()
  })
  const resume = useHandler(async () => {
    const runId = view?.unfinished?.runId
    const draft = passageHint ? undefined : target?.takeDraft?.()
    if (runId && needsChoice) {
      openRerun({ source: { continueFrom: runId }, draft })
      return
    }
    if (runId && await writing.continueFrom(runId, draft?.text || undefined)) draft?.clear()
  })
  const continueWritten = useHandler(() => { void resume() })
  const rewrite = useHandler(() => {
    if (needsChoice || (!activeRun && focused?.referenceKey && (focused.checkpoints.length || pendingReferences))) openRerun()
    else void writing.write()
  })
  const handoff = useHandler(() => { setHandoffOpen(true) })
  const closeHandoff = useHandler(() => { setHandoffOpen(false) })
  const ready = useHandler(() => {
    setHandoffOpen(false)
    setExpanded(false)
  })
  const runPrimary = useHandler(() => {
    if (!view || !action) return
    switch (action.kind) {
      case 'write': if (action.again) rewrite(); else send(); break
      case 'check': writing.check(); break
      case 'confirm': writing.adopt(action.following); break
      case 'amend': void manuscript.amend(); break
      case 'sync': openPanel(); setTab('basis'); break
      case 'locate': openManuscript(action.position); break
      case 'prerequisite': case 'next-step': case 'next-stage': navigate(action.position); break
      case 'handoff': handoff(); break
      case 'gate': case 'writing': case 'candidate': case 'none': break
    }
  })
  const working = isWriting(activeRun)
  const stopped = working ? undefined : focused?.stoppedRun ?? focused?.unfinished ?? writing.stopped
  const stoppedId = stopped?.runId
  const retry = useHandler(() => {
    if (!stoppedId) return
    if (needsChoice) openRerun({ source: { retryFrom: stoppedId } })
    else void writing.retry(stoppedId)
  })
  const dismissStatus = useHandler(() => { setDismissed(stoppedId) })
  const selectStep = useHandler((position: Position) => {
    if (stoppedId && samePosition(position, activeFocus)) {
      setDismissed(undefined)
      if (hasManuscript) openPanel()
    }
    navigate(position)
  })
  if (view && !isSamePlaybookScope(view.scope, scope)) {
    return <p className={styles.empty} role="alert">{t('canvasUnavailable')}</p>
  }

  const intro = stage && (
    <div className={styles.intro} data-testid="stage-intro">
      <section>
        <h3>{stage.title}</h3>
        <p>{stage.openingMessage || formatMessage(t('stageIntro'), { stage: stage.title })}</p>
        <ol>
          {steps.map(item => <li key={item.position.stepId} aria-current={item.current ? 'step' : undefined}>
            {item.title}
          </li>)}
        </ol>
        <WritingChanges />
      </section>
    </div>
  )
  // 关闭状态只影响本次运行。候选稿和手改稿仍可按原流程采用。
  const compact = split && !panel.closed && (expanded || narrow)
  const visible = stopped && dismissed !== stoppedId
  const inPanel = split && !panel.closed
  const resumePrimary = canResume && (action?.kind === 'write'
    || (visible && step?.status === 'done' && action?.kind !== 'prerequisite' && action?.kind !== 'gate'))
    ? continueWritten : undefined
  const writingDisabled = failed || !connected || writing.busy
  const canRetry = (stopped?.state === 'failed' || stopped?.state === 'interrupted')
    && !focused?.unfinished && !focused?.autoWrite && !activeRun && focused?.actions.includes('estimate')
    && !manuscript.dirty && !manuscript.busy
  const stoppedText = stopped && (focused?.stoppedRun?.reason ?? writing.stopped?.reason
    ?? (stopped.state === 'unknown' ? 'writeUnknown' : stopped.state === 'failed' ? 'writeFailed'
      : stopped.state === 'interrupted' ? 'writeInterrupted' : focused?.unfinished ? 'incomplete' : 'stoppedCancelled'))
  const status = visible && stoppedText && (
    <>
      <IconWarningOutlineRegular aria-hidden="true" size={16} />
      {!inPanel && step ? <span className={styles.statusStep} title={step.title}>{step.title}</span> : null}
      <span className={styles.statusText} role="status" title={t(stoppedText)}>{t(stoppedText)}</span>
      {canResume ? (
        <>
          <Button disabled={writingDisabled} onClick={rewrite} variant="ghost">{t('restartWriting')}</Button>
          <Button disabled={writingDisabled} onClick={continueWritten} variant="ghost">{t('continueWritten')}</Button>
        </>
      ) : canRetry ? (
        <Button disabled={writingDisabled} onClick={retry} variant="primary">{t('retry')}</Button>
      ) : null}
      <button aria-label={t('dismissWriting')} className={styles.iconButton} onClick={dismissStatus} title={t('dismissWriting')} type="button">
        <IconCloseOutlineRegular aria-hidden="true" size={16} />
      </button>
    </>
  )
  const progress = visible ? (inPanel ? null : (
    <section className={styles.progress} data-testid="writing-card"><div className={styles.progressRow}>{status}</div></section>
  )) : focused && (
    <WritingCard
      key={positionKey}
      reviewDisabled={writingDisabled}
      manuscriptOpen={!panel.closed}
      onOpen={jump}
      onOpenManuscript={openPanel}
      onRewrite={rewrite}
      source={live}
      step={step}
      steps={steps}
      t={t}
      view={focused}
      writing={writing}
    />
  )
  const card = focused && (
    <>
      {compact ? null : progress}
      {availableModel && <span className={styles.stepModel} title={availableModel.model}>
        {formatMessage(t('writingModel'), { model: availableModel.model })}
      </span>}
    </>
  )

  return (
    <div className={styles.workspace} data-testid="playbook-script-detail" data-writing-workspace="" ref={setWorkspace}>
      <header className={styles.header} data-window-drag>
        <button aria-label={t('detailBackToList')} className={styles.iconButton} data-testid="script-detail-back"
          onClick={onBackToList} title={t('detailBackToList')} type="button">
          <IconChevronLeftOutlineRegular aria-hidden="true" size={18} />
        </button>
        <h2 className={styles.title} data-testid="script-detail-title" title={displayTitle}>{displayTitle}</h2>
        {view && activeFocus ? (
          <>
            {view.stages.length > 0 && <StageNav focus={activeFocus} onSelect={navigate} t={t} view={view} />}
            <div className={styles.headerTools}>
              {stage?.episodic && view.episodes.length > 0 ? (
                <EpisodeScopePicker
                  actions={actions}
                  connected={connected}
                  onAutoWriteStarted={followAutoWrite}
                  onReload={reload}
                  onSelectEpisode={selectEpisode}
                  stageId={stage.id}
                  t={t}
                  view={view}
                  viewedEpisode={activeFocus.episode}
                />
              ) : null}
              {stage?.episodic && view.episodes.length > 0 ? <EpisodeActions actions={actions} onUpdated={updateEpisodes} script={view} t={t} /> : null}
              <MaterialEntries material={request?.position ? undefined : request?.document} actions={actions} navigate={openManuscript} locked={locked} reload={reload}
                documentCopy={documentCopy} t={t} view={view} />
            </div>
          </>
        ) : null}
      </header>

      <div className={steps.length ? styles.rail : undefined}>
        {steps.length > 0 && <StepRail onSelect={selectStep} steps={steps} t={t} unfinished={!!stoppedId} />}
        {view?.affectedDrafts?.length ? <DraftUpdates key={view.id} view={view} actions={actions} place={place}
          disabled={updating || !connected} reload={reload} t={t} documentCopy={documentCopy} /> : null}
        {step && <span className={styles.stepCount}>{formatMessage(t('stepOf'), { current: step.no, total: steps.length })}</span>}
      </div>

      <WorkspaceSplit
        aside={!split || panel.closed ? undefined : focused ? (
          <PassageDock.Provider value={passageDock}>
            <ManuscriptPanel
              place={place}
              actions={actions}
              status={status}
              documentCopy={documentCopy}
              expanded={expanded}
              key={positionKey}
              locked={updating
                || (!!activeRun && (activeRun.state !== 'awaiting_checkpoint' || !samePosition(activeRun.position, focused.focus)))}
              manuscript={manuscript}
              navigate={followLink}
              onBack={trail.length ? back : undefined}
              revision={revision}
              onRevision={setRevision}
              scrollOffsets={scrollOffsets}
              positionKey={positionKey}
              onClose={closePanel}
              openMaterial={editDocument}
              onTab={selectTab}
              onToggleExpanded={toggleExpanded}
              source={live}
              step={step}
              t={t}
              tab={tab}
              conversation={sessionId ? actions.selectionConversation?.(sessionId) : undefined}
              view={focused}
              writing={writing}
            />
          </PassageDock.Provider>
        ) : <p className={styles.empty} role="status">{t('detailLoading')}</p>}
        expanded={expanded}
        outputs={panel.closed && focused && step && (
          <ScriptOutputsCard actions={actions} view={focused} step={step} t={t}
            hasManuscript={hasManuscript} version={manuscript.data?.current.version ?? manuscript.saved?.version}
            onOpen={jump} />
        )}
        onResize={resizePanel}
        resizeLabel={t('manuscriptResize')}
        width={panel.width}
      >
        <section aria-label={t('conversationHeading')} className={styles.conversation} data-testid="playbooks-conversation-pane"
          {...{ [WRITING_CONVERSATION]: '' }}>
          <div className={styles.conversationBody}>
            <WritingResults value={view && { view, place, t, open: jump, actions, documentCopy, sessionId }}>
              {conversation ?? intro}
              {target?.introHost && createPortal(intro, target.introHost)}
            </WritingResults>
          </div>
          {card && (target ? createPortal(card, target.element) : card)}
          {!target && <div ref={setFallback} />}
        </section>
      </WorkspaceSplit>

      {failed ? (
        <div className={styles.notice} data-testid="script-detail-error" role="alert">
          <span>{t('detailError')} {t(mapPlaybookErrorKey(syncError))}</span>
          <Button onClick={reload}>{t('detailReload')}</Button>
        </div>
      ) : null}
      {unavailable && <div className={styles.notice} role="alert">{t('contentUnavailable')}</div>}
      {contextError && <div className={styles.notice} role="alert">{t('writingContextError')}</div>}
      {missingModel && <div className={styles.notice} role="status">{stepModel.model} · {t('missingModel')}</div>}
      {focused ? (
        <StageRunNotices
          actions={actions}
          connected={connected}
          locked={locked}
          manuscript={manuscript}
          onAutoWriteStarted={followAutoWrite}
          onNavigate={jump}
          onOpenPrice={actions.openModelPrice}
          onReload={reload}
          t={t}
          view={focused}
          writing={writing}
        />
      ) : null}
      {focused && action ? (
        <StageActionBar
          action={action}
          progress={compact && working ? progress : null}
          resume={resumePrimary}
          gate={action.kind === 'gate' && <EpisodeGate actions={actions} count={action.count} disabled={locked}
            key={focused.id + ':' + String(action.count)} onUpdated={enterEpisodes} script={focused} t={t} />}
          busy={writing.busy || (manuscript.busy && !!focused.checkpoints.length)}
          canOpenHandoff={!activeRun && !autoRunning && !failed}
          canRewrite={connected && step?.status === 'done' && focused.actions.includes('estimate') && !manuscript.dirty}
          disabled={failed || (writing.candidateEdited && action.kind === 'confirm') || (!connected && (resumePrimary !== undefined || action.kind === 'write' || action.kind === 'confirm'))}
          exportButton={<WorkExportButton actions={actions} key={focused.id} script={focused} t={t} />}
          notice={connected ? writing.candidateEdited ? t('candidateEdited') : undefined : sessionNotice}
          onKeep={writing.keep}
          onHistory={showHistory}
          onHandoff={handoff}
          onPrimary={runPrimary}
          onRewrite={rewrite}
          t={t}
          view={focused}
        />
      ) : (
        <footer className={styles.actionBar}><p className={styles.actionHint} data-testid="script-detail-loading" role="status">{failed ? '' : t('detailLoading')}</p></footer>
      )}

      {handoffOpen && focused && <HandoffDialog actions={actions}
        key={JSON.stringify([focused.id, focused.episodeKeys, focused.finalDrafts])}
        onClose={closeHandoff} onReady={ready} t={t} destinations={destinations} place={place} view={focused} />}
      {rerun && focused && step && <RerunDialog options={rerun} key={positionKey} view={focused}
        step={step.title} writing={writing} t={t} hasDraft={hasDraft} onClose={closeRerun}
        disabled={!connected || failed || manuscript.dirty || manuscript.busy || autoRunning} />}
      {historyOpen && focused ? (
        <CheckpointDialog actions={actions} key={focused.id} dirty={manuscript.dirty}
          hasDraft={hasDraft}
          locked={locked} onClose={closeHistory} onReopened={reopened} reload={reload}
          t={t} view={focused} />
      ) : null}
    </div>
  )
}
