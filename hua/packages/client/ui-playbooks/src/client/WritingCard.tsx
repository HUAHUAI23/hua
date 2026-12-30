/** 会话输入框上方的单行写作状态。过程与各步稿件按需展开。 */
import { useState, type ReactNode } from 'react'
import {
  extractMarkdownPlainText, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconLoadingOutlineRegular, IconWarningOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from '@hua/ui-kit/client'
import type { Position, RunView, ScriptView, WritingPhase } from '@hua/playbooks/types'
import { autoWriteProgress } from './episodeScope.ts'
import { locationLabel } from './BasisPath.tsx'
import { isWriting, useLiveWriting, useNow, type LiveWritingSource } from './liveWriting.ts'
import { formatMessage, STEP_LABELS, type PlaybooksLocaleKey, type TranslateFn } from './locales.ts'
import { samePosition, type StepItem, type StepStatus } from './progress.ts'
import { useFollowScroll } from './useFollowScroll.ts'
import { useHandler } from './useHandler.ts'
import type { Writing } from './useWriting.ts'
import styles from './workspace.module.css'

/** 超过此时长没有收到模型输出时说明仍在等待。 */
const QUIET_MS = 20_000

const PHASES = {
  reading: 'phaseReading', waiting: 'phaseWaiting', thinking: 'phaseThinking', writing: 'phaseWriting',
  checking: 'phaseChecking', repairing: 'phaseRepairing',
} as const satisfies Record<WritingPhase, PlaybooksLocaleKey>

/** 有稿件可看的步骤状态。 */
const STARTED: ReadonlySet<StepStatus> = new Set(['done', 'edited', 'redo', 'review', 'writing', 'unknown'])

function placeLabel(view: ScriptView, position: Position, t: TranslateFn): string {
  const step = view.method.stages.find(stage => stage.id === position.stageId)?.steps.find(item => item.id === position.stepId)
  const title = step?.title ?? position.stepId
  return position.episode === null ? title
    : formatMessage(t('cardStep'), { stage: formatMessage(t('episodeNumberLabel'), { episode: position.episode }), step: title })
}

function elapsedLabel(milliseconds: number, t: TranslateFn): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  return seconds < 60 ? formatMessage(t('elapsedSeconds'), { seconds })
    : formatMessage(t('elapsedMinutes'), { minutes: Math.floor(seconds / 60), seconds: String(seconds % 60).padStart(2, '0') })
}

function WritingProgress({ view, run, source, drafts, showCharacters, disabled, onOpen, onStop, t }: {
  readonly view: ScriptView
  readonly run: RunView
  readonly source: LiveWritingSource
  readonly drafts: ReactNode
  readonly showCharacters: boolean
  readonly disabled: boolean
  readonly onOpen: (position: Position) => void
  readonly onStop: () => void
  readonly t: TranslateFn
}) {
  const live = useLiveWriting(source, run.id)
  const now = useNow()
  const [expanded, setExpanded] = useState(false)
  const toggle = useHandler(() => { setExpanded(value => !value) })
  const open = useHandler(() => { onOpen(run.position) })
  const auto = view.autoWrite?.state === 'running' ? view.autoWrite : undefined
  const progress = auto && autoWriteProgress(auto, run.position.episode ?? auto.fromEpisode, t)
  const materials = live?.materials.map(({ documentId, position }) =>
    !position && documentId !== view.source.documentId
      ? view.supplements?.find(item => item.documentId === documentId)?.title ?? t('supplementRemoved')
      : locationLabel(view, position, t))
  return (
    <>
      <div className={styles.progressRow} data-testid={auto ? 'auto-write-notice' : undefined}>
        <IconLoadingOutlineRegular aria-hidden="true" className={styles.spin} size={16} />
        <button className={styles.cardOpen} onClick={open} title={progress ?? t('openManuscript')} type="button">
          {placeLabel(view, run.position, t)}
          {auto ? ' · ' + formatMessage(t('autoWriteRange'), { from: auto.fromEpisode, to: auto.toEpisode }) : null}
        </button>
        <span className={styles.phase} role="status">{t(PHASES[live?.phase ?? 'reading'])}</span>
        {live ? <span className={styles.metrics}>{elapsedLabel(now - live.startedAt, t)}</span> : null}
        {live?.text && showCharacters
          ? <span className={styles.metrics}>{formatMessage(t('characters'), { count: live.text.length })}</span> : null}
        <button aria-expanded={expanded} aria-label={t('writingProcess')} className={styles.cardToggle} onClick={toggle} title={t('writingProcess')} type="button">
          <IconChevronDownOutlineRegular aria-hidden="true" size={14} />
        </button>
        <Button data-testid={auto ? 'auto-write-notice-stop' : undefined} disabled={disabled} onClick={onStop} variant="ghost">
          {t(auto ? 'autoWriteStop' : 'writingCancel')}
        </Button>
      </div>
      {expanded ? (
        <div className={styles.process} data-testid="writing-process">
          {progress ? <p>{progress}</p> : null}
          {drafts}
          {live && now - live.activeAt >= QUIET_MS ? <p className={styles.muted} role="status">{t('writingQuiet')}</p> : null}
          <p>{formatMessage(t('processMaterials'), { materials: materials?.join(t('listSeparator')) || t('processNoMaterials') })}</p>
          {live?.phase === 'repairing' ? <p>{t('processRepairing')}</p> : null}
          <p>{t(live?.thinking ? 'processThinking' : 'processNoThinking')}</p>
          {live?.thinking ? <Thinking text={live.thinking} /> : null}
        </div>
      ) : null}
    </>
  )
}

function Thinking({ text }: { readonly text: string }) {
  const { container, onScroll } = useFollowScroll<HTMLPreElement>(text)
  return <pre className={styles.excerpt} onScroll={onScroll} ref={container} tabIndex={0}>{text}</pre>
}

/**
 * @param props - 当前步骤、写作过程和稿件操作。
 * @returns 本阶段的进度卡，尚未写过任何一步时收起。
 */
export function WritingCard({ view, step, steps, writing, source, disabled, manuscriptOpen, onOpen, onOpenManuscript, onRewrite, t }: {
  readonly view: ScriptView
  readonly step: StepItem | undefined
  /** 当前阶段、所选分集的步骤。 */
  readonly steps: readonly StepItem[]
  readonly writing: Writing
  readonly source: LiveWritingSource
  readonly disabled: boolean
  readonly manuscriptOpen: boolean
  readonly onOpen: (position: Position) => void
  readonly onOpenManuscript: () => void
  readonly onRewrite: () => void
  readonly t: TranslateFn
}) {
  const [expanded, setExpanded] = useState(false)
  const toggle = useHandler(() => { setExpanded(value => !value) })
  if (!step) return null
  const { candidate, ended } = writing
  const run = view.activeRun
  const stage = view.method.stages.find(item => item.id === view.focus.stageId)
  const locked = disabled || writing.busy
  const working = isWriting(run)
  const reviewing = step.status === 'review'
  const started = steps.length > 1 ? steps.filter(item => STARTED.has(item.status)) : []
  const list = started.length ? (
    <ul aria-label={t('cardSteps')} className={styles.cardSteps}>
      {started.map(item => <li key={item.position.stepId}><StepLink item={item} onOpen={onOpen} t={t} /></li>)}
    </ul>
  ) : null
  const plain = step.status === 'done' || step.status === 'ready'
  if (!working && plain && !list && !ended) return null
  const label = reviewing ? formatMessage(t('cardReview'), { step: step.title })
    : plain && stage ? formatMessage(t('cardStage'), {
      stage: stage.title, done: steps.filter(item => item.status === 'done').length, total: steps.length,
    }) : step.title
  const hint = step.status === 'redo' ? t('cardRedo') : step.status === 'edited' ? t('cardEdited')
    : step.status === 'waiting' ? t('cardWaiting') : step.status === 'unknown' ? t('cardUnknown')
    : reviewing && view.changes.length ? t('cardOutdated')
    : reviewing && candidate === undefined && !writing.disconnected ? t('writingUnavailable') : undefined
  const excerpt = candidate !== undefined && !manuscriptOpen
  return (
    <section aria-label={t('cardLabel')} className={styles.progress} data-status={working ? 'writing' : step.status} data-testid="writing-card">
      {working ? (
        <WritingProgress disabled={locked || run.state !== 'running'} drafts={list} key={run.id} onOpen={onOpen} onStop={writing.stop} run={run}
          showCharacters={!manuscriptOpen || !samePosition(run.position, view.focus)} source={source} t={t} view={view} />
      ) : ended ? <EndedElsewhere ended={ended} onOpen={onOpen} t={t} view={view} /> : (
        <>
          <div className={styles.progressRow}>
            {hint ? <IconWarningOutlineRegular aria-hidden="true" size={16} /> : <IconCheckOutlineRegular aria-hidden="true" size={16} />}
            <span className={styles.progressTitle} title={label}>{label}</span>
            {hint ? <span className={styles.phase} role="status" title={hint}>{hint}</span> : null}
            {list || excerpt ? (
              <button aria-expanded={expanded} aria-label={t('cardSteps')} className={styles.cardToggle} onClick={toggle} title={t('cardSteps')} type="button">
                <IconChevronDownOutlineRegular aria-hidden="true" size={14} />
              </button>
            ) : null}
            {excerpt ? <Button onClick={onOpenManuscript} variant="ghost">{t('openManuscript')}</Button> : null}
            {reviewing ? (
              <>
                <Button disabled={locked || writing.candidateEdited || !view.actions.includes('reject')} onClick={writing.reject} variant="ghost">{t('discardCandidate')}</Button>
                <Button disabled={locked || writing.candidateEdited || !view.actions.includes('reject')} onClick={onRewrite} variant="ghost">{t('rewrite')}</Button>
              </>
            ) : null}
          </div>
          {expanded ? (
            <div className={styles.process}>
              {list}
              {excerpt ? <pre className={styles.excerpt} data-testid="candidate-excerpt">{extractMarkdownPlainText(candidate)}</pre> : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  )
}

/** 失败的是另一步时在此说明，作者可能已离开那一步。 */
function EndedElsewhere({ ended, view, onOpen, t }: {
  readonly ended: NonNullable<Writing['ended']>
  readonly view: ScriptView
  readonly onOpen: (position: Position) => void
  readonly t: TranslateFn
}) {
  const open = useHandler(() => { onOpen(ended.position) })
  return (
    <div className={styles.cardRow} role="status">
      <span className={styles.cardTitle}>{formatMessage(t('cardUnfinished'), { step: placeLabel(view, ended.position, t) })}</span>
      <Button onClick={open} variant="ghost">{t('cardSee')}</Button>
    </div>
  )
}

function StepLink({ item, onOpen, t }: {
  readonly item: StepItem
  readonly onOpen: (position: Position) => void
  readonly t: TranslateFn
}) {
  const open = useHandler(() => { onOpen(item.position) })
  return (
    <button aria-current={item.current ? 'step' : undefined} className={styles.cardStep} data-status={item.status} onClick={open} type="button">
      {item.status === 'done' ? <IconCheckOutlineRegular aria-hidden="true" size={12} /> : <span aria-hidden="true" className={styles.cardDot} />}
      {item.title}
      <span className={styles.srOnly}>{t(STEP_LABELS[item.status])}</span>
    </button>
  )
}
