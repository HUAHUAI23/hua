/** 会话输入框上方的进度卡：一次只有一张，显示当前阶段写到哪一步，并可点开各步稿件。 */
import { useState } from 'react'
import {
  extractMarkdownPlainText, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconLoadingOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from '@hua/ui-kit/client'
import type { Position, RunView, ScriptView, WritingPhase } from '@hua/playbooks/types'
import { locationLabel } from './BasisPath.tsx'
import { isWriting, useLiveWriting, useNow, type LiveWritingSource } from './liveWriting.ts'
import { formatMessage, STEP_LABELS, STOPPED, type PlaybooksLocaleKey, type TranslateFn } from './locales.ts'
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

function WritingProgress({ view, run, source, showCharacters, disabled, onOpen, onStop, t }: {
  readonly view: ScriptView
  readonly run: RunView
  readonly source: LiveWritingSource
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
  const materials = live?.materials.map(({ documentId, position }) =>
    !position && documentId !== view.source.documentId
      ? view.supplements?.find(item => item.documentId === documentId)?.title ?? t('supplementRemoved')
      : locationLabel(view, position, t))
  return (
    <>
      <div className={styles.cardRow}>
        <IconLoadingOutlineRegular aria-hidden="true" className={styles.spin} size={16} />
        <button className={styles.cardOpen} onClick={open} title={t('openManuscript')} type="button">{placeLabel(view, run.position, t)}</button>
        <Button disabled={disabled} onClick={onStop} variant="ghost">{t('writingCancel')}</Button>
      </div>
      <div className={styles.cardRow}>
        <span className={styles.muted} role="status">{t(PHASES[live?.phase ?? 'reading'])}</span>
        {live ? <span className={styles.metrics}>{elapsedLabel(now - live.startedAt, t)}</span> : null}
        {live?.text && showCharacters
          ? <span className={styles.metrics}>{formatMessage(t('characters'), { count: live.text.length })}</span> : null}
        {live ? (
          <button aria-expanded={expanded} className={styles.cardToggle} onClick={toggle} type="button">
            {t('writingProcess')}<IconChevronDownOutlineRegular aria-hidden="true" size={14} />
          </button>
        ) : null}
      </div>
      {live && now - live.activeAt >= QUIET_MS ? <p className={styles.muted} role="status">{t('writingQuiet')}</p> : null}
      {live && expanded ? (
        <div className={styles.process} data-testid="writing-process">
          <p>{formatMessage(t('processMaterials'), { materials: materials?.join(t('listSeparator')) || t('processNoMaterials') })}</p>
          {live.phase === 'repairing' ? <p>{t('processRepairing')}</p> : null}
          <p>{t(live.thinking ? 'processThinking' : 'processNoThinking')}</p>
          {live.thinking ? <Thinking text={live.thinking} /> : null}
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
export function WritingCard({ view, step, steps, writing, source, disabled, manuscriptOpen, onOpen, onOpenManuscript, onRewrite, onContinue, t }: {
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
  readonly onContinue: () => void
  readonly t: TranslateFn
}) {
  if (!step) return null
  const { candidate, ended } = writing
  const run = view.activeRun
  const stage = view.method.stages.find(item => item.id === view.focus.stageId)
  const locked = disabled || writing.busy
  const working = isWriting(run)
  const reviewing = step.status === 'review'
  const unfinished = working ? undefined : view.unfinished
  // 已有正式稿的步骤，未写完的改写只附带说明。
  const drafted = step.status === 'done' || step.status === 'edited' || step.status === 'redo'
  const plain = !working && (step.status === 'done' || (step.status === 'ready' && !unfinished))
  const drafts = steps.length > 1 ? steps.filter(item => STARTED.has(item.status)) : []
  // 标题已写明正在处理的步骤，只有这一步时不再列一遍。
  const started = plain || drafts.some(item => !item.current) ? drafts : []
  if (plain && !started.length && !ended && !unfinished) return null
  const stageStep = !stage || stage.title === step.title ? step.title : formatMessage(t('cardStep'), { stage: stage.title, step: step.title })

  return (
    <section aria-label={t('cardLabel')} className={styles.card} data-status={working ? 'writing' : step.status} data-testid="writing-card">
      {working ? (
        <WritingProgress disabled={locked || run.state !== 'running'} onOpen={onOpen} onStop={writing.stop} run={run}
          showCharacters={!manuscriptOpen || !samePosition(run.position, view.focus)} source={source} t={t} view={view} />
      ) : plain && !started.length ? null : (
        <div className={styles.cardRow}>
          <strong className={styles.cardTitle}>{reviewing ? formatMessage(t('cardReview'), { step: step.title })
            : unfinished && !drafted ? formatMessage(t('cardUnfinished'), { step: step.title })
            : plain && stage ? formatMessage(t('cardStage'), {
              stage: stage.title, done: steps.filter(item => item.status === 'done').length, total: steps.length,
            }) : stageStep}</strong>
        </div>
      )}

      {started.length ? (
        <ul aria-label={t('cardSteps')} className={styles.cardSteps}>
          {started.map(item => <li key={item.position.stepId}><StepLink item={item} onOpen={onOpen} t={t} /></li>)}
        </ul>
      ) : null}

      {ended && !working ? <EndedElsewhere ended={ended} onOpen={onOpen} t={t} view={view} /> : null}

      {unfinished ? (
        <p className={styles.muted}>{drafted || reviewing ? t('unfinishedExists') : formatMessage(t('unfinishedKept'), {
          reason: t(unfinished.state === 'unknown' ? 'cardUnknown' : STOPPED[unfinished.state]),
        })}</p>
      ) : null}
      {working ? null : (
        <>
          {step.status === 'redo' ? <p className={styles.muted}>{t('cardRedo')}</p> : null}
          {step.status === 'edited' ? <p className={styles.muted}>{t('cardEdited')}</p> : null}
          {step.status === 'waiting' ? <p className={styles.muted}>{t('cardWaiting')}</p> : null}
          {step.status === 'unknown' && !unfinished ? <p className={styles.muted}>{t('cardUnknown')}</p> : null}
        </>
      )}

      {candidate !== undefined && !manuscriptOpen ? <pre className={styles.excerpt} data-testid="candidate-excerpt">{extractMarkdownPlainText(candidate)}</pre> : null}
      {reviewing && view.changes.length > 0 ? <p className={styles.muted} role="status">{t('cardOutdated')}</p> : null}
      {reviewing && candidate === undefined && !writing.disconnected ? <p className={styles.muted} role="status">{t('writingUnavailable')}</p> : null}

      {reviewing || unfinished ? (
        <div className={styles.cardActions}>
          {(candidate !== undefined || unfinished) && !manuscriptOpen
            ? <Button onClick={onOpenManuscript} variant="ghost">{t('openManuscript')}</Button> : null}
          {reviewing ? (
            <>
              <Button disabled={locked || writing.candidateEdited || !view.actions.includes('reject')} onClick={writing.reject} variant="ghost">{t('discardCandidate')}</Button>
              <Button disabled={locked || writing.candidateEdited || !view.actions.includes('reject')} onClick={onRewrite}>{t('rewrite')}</Button>
            </>
          ) : null}
          {unfinished?.continuable
            ? <Button disabled={locked || writing.candidateEdited} onClick={onContinue}>{t('continueWritten')}</Button> : null}
        </div>
      ) : null}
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
