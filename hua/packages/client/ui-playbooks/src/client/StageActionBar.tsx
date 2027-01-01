/** 工作区底部工具条：左侧说明此刻的情况，右侧是唯一的主操作。移植 mina StageActionBar 的布局与状态划分。 */
import type { ReactNode } from 'react'
import { IconChevronRightOutlineRegular, IconClockOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from '@hua/ui-kit/client'
import type { Position, ScriptView } from '@hua/playbooks/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { PrimaryAction } from './progress.ts'
import styles from './workspace.module.css'

function actionCopy(action: PrimaryAction, view: ScriptView, t: TranslateFn): { readonly label: string, readonly hint: string } {
  const stepAt = (position: Position) => {
    const step = view.method.stages.find(stage => stage.id === position.stageId)?.steps.find(item => item.id === position.stepId)
    const title = step?.title ?? position.stepId
    return position.episode === null || position.episode === view.focus.episode ? title
      : `${formatMessage(t('episodeNumberLabel'), { episode: position.episode })} · ${title}`
  }
  const stageAt = (id: Position['stageId']) => view.method.stages.find(stage => stage.id === id)?.title ?? id
  switch (action.kind) {
    case 'gate': return { label: t('gateSubmit'), hint: t('gateHint') }
    case 'write': return action.again && !view.activeRun && view.referenceKey
      ? { label: formatMessage(t('rerunStep'), { step: stepAt(view.focus) }), hint: t('rerunHint') }
      : action.again
      ? { label: formatMessage(t('barRewrite'), { step: stepAt(view.focus) }), hint: t('barRewriteHint') }
      : { label: formatMessage(t('barWrite'), { step: stepAt(view.focus) }), hint: t('barWriteHint') }
    case 'writing': return { label: '', hint: '' }
    case 'check': return { label: t('writingReconcile'), hint: t('barCheckHint') }
    case 'candidate': return { label: t('barConfirm'), hint: t('barCandidateHint') }
    case 'confirm': return action.following?.missing
      ? { label: formatMessage(t('barConfirmMissing'), { step: stepAt(action.following.missing) }), hint: t('barConfirmMissingHint') }
      : action.following ? { label: formatMessage(t('barConfirmNext'), { step: stepAt(action.following.position) }), hint: t('barConfirmHint') }
      : { label: formatMessage(t('barConfirmStage'), { stage: stageAt(view.focus.stageId) }), hint: t('barConfirmHint') }
    case 'amend': return { label: t('barAmend'), hint: t('barAmendHint') }
    case 'sync': return { label: t('barSync'), hint: t('barSyncHint') }
    case 'locate': return { label: formatMessage(t('barLocate'), { step: stepAt(action.position) }), hint: t('barLocateHint') }
    case 'prerequisite': return { label: formatMessage(t('barPrerequisite'), { step: stepAt(action.position) }), hint: t('barPrerequisiteHint') }
    case 'next-step': return { label: formatMessage(t('barNextStep'), { step: stepAt(action.position) }), hint: t('barDoneHint') }
    case 'next-stage': return { label: formatMessage(t('barNextStage'), { stage: stageAt(action.position.stageId) }), hint: t('barStageDoneHint') }
    case 'handoff': return { label: t('barHandoff'), hint: t('barHandoffHint') }
    case 'none': return { label: '', hint: t('barNoneHint') }
    default: return assertNever(action)
  }
}

/**
 * @param props - 当前主操作、是否可执行，以及不与主操作竞争的次要操作。
 * @returns 固定在底部的工具条。
 */
export function StageActionBar({ action, view, gate, progress, resume, exportButton, notice, busy, disabled, canRewrite, canHandoff, onPrimary, onRewrite, onKeep, onHandoff, onHistory, t }: {
  readonly progress: ReactNode
  readonly resume: (() => void) | undefined
  readonly gate: ReactNode
  readonly exportButton: ReactNode
  readonly action: PrimaryAction
  readonly view: ScriptView
  /** 暂时不能操作的原因，代替默认说明。 */
  readonly notice: string | undefined
  readonly busy: boolean
  readonly disabled: boolean
  /** 已采用的步骤仍可重写。 */
  readonly canRewrite: boolean
  readonly canHandoff: boolean
  readonly onHistory: () => void
  readonly onPrimary: () => void
  readonly onRewrite: () => void
  readonly onKeep: () => void
  readonly onHandoff: () => void
  readonly t: TranslateFn
}) {
  const { label, hint } = actionCopy(action, view, t)
  return (
    <footer aria-label={t('barLabel')} className={styles.actionBar} data-action={action.kind} role="toolbar">
      <Button onClick={onHistory} variant="ghost">
        <IconClockOutlineRegular aria-hidden="true" size={16} />{t('stepHistory')}
      </Button>
      {progress ?? <p className={styles.actionHint}>{notice ?? (resume ? '' : hint)}</p>}
      {exportButton}
      {view.keepChanges && action.kind === 'write' && !resume
        ? <Button disabled={disabled || busy} onClick={onKeep} variant="ghost">{t('keepDraft')}</Button> : null}
      {canRewrite && !resume ? <Button disabled={disabled || busy} onClick={onRewrite} variant="ghost">{t('rerun')}</Button> : null}
      {canHandoff && action.kind !== 'handoff'
        ? <Button disabled={disabled || busy} onClick={onHandoff} variant="ghost">{t('barHandoff')}</Button> : null}
      {resume ? (
        <Button busy={busy} data-testid="writing-primary" disabled={disabled} onClick={resume} variant="primary">{t('continueWritten')}</Button>
      ) : action.kind === 'gate' ? gate : action.kind === 'none' || action.kind === 'writing' ? null : (
        <Button
          busy={busy}
          data-testid="writing-primary"
          disabled={disabled || action.kind === 'candidate'}
          onClick={onPrimary}
          variant="primary"
        >
          {label}
          {action.kind === 'next-step' || action.kind === 'next-stage'
            ? <IconChevronRightOutlineRegular aria-hidden="true" size={14} /> : null}
        </Button>
      )}
    </footer>
  )
}
