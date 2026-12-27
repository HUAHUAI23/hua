/** 写作进度、候选稿摘要和审阅操作。 */
import { extractMarkdownPlainText, IconLoadingOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from '@hua/ui-kit/client'
import type { ScriptView } from '@hua/playbooks/types'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { StepItem } from './progress.ts'
import type { Writing } from './useWriting.ts'
import styles from './workspace.module.css'

/**
 * @param props - 当前步骤、写作状态和稿件操作。
 * @returns 会话输入框上方的状态卡，未开始或已采用时收起。
 */
export function WritingCard({ view, step, writing, disabled, manuscriptOpen, onOpenManuscript, onRewrite, t }: {
  readonly view: ScriptView
  readonly step: StepItem | undefined
  readonly writing: Writing
  readonly disabled: boolean
  readonly manuscriptOpen: boolean
  readonly onOpenManuscript: () => void
  readonly onRewrite: () => void
  readonly t: TranslateFn
}) {
  if (!step || step.status === 'ready' || step.status === 'done') return null
  const { candidate, progress } = writing
  const stage = view.method.stages.find(item => item.id === view.focus.stageId)
  const locked = disabled || writing.busy
  const reviewing = step.status === 'review'

  return (
    <section aria-label={t('cardLabel')} className={styles.card} data-status={step.status} data-testid="writing-card">
      {step.status === 'writing' ? (
        <div className={styles.cardRow} role="status">
          <IconLoadingOutlineRegular aria-hidden="true" className={styles.spin} size={16} />
          <strong className={styles.cardTitle}>{formatMessage(t('cardWriting'), { step: step.title })}</strong>
          {progress && progress.total > 1 ? <span className={styles.muted}>{progress.completed} / {progress.total}</span> : null}
          <Button disabled={locked || !view.actions.includes('cancel')} onClick={writing.stop} variant="ghost">{t('writingCancel')}</Button>
        </div>
      ) : (
        <div className={styles.cardRow}>
          <strong className={styles.cardTitle}>{reviewing
            ? formatMessage(t('cardReview'), { step: step.title })
            : !stage || stage.title === step.title ? step.title : formatMessage(t('cardStep'), { stage: stage.title, step: step.title })}</strong>
        </div>
      )}

      {step.status === 'redo' ? <p className={styles.muted}>{t('cardRedo')}</p> : null}
      {step.status === 'edited' ? <p className={styles.muted}>{t('cardEdited')}</p> : null}
      {step.status === 'waiting' ? <p className={styles.muted}>{t('cardWaiting')}</p> : null}
      {step.status === 'unknown' ? <p className={styles.muted}>{t('cardUnknown')}</p> : null}

      {candidate !== undefined && !manuscriptOpen ? <pre className={styles.excerpt} data-testid="candidate-excerpt">{extractMarkdownPlainText(candidate)}</pre> : null}
      {reviewing && view.changes.length > 0 ? <p className={styles.muted} role="status">{t('cardOutdated')}</p> : null}
      {reviewing && candidate === undefined && !writing.disconnected ? <p className={styles.muted} role="status">{t('writingUnavailable')}</p> : null}

      {reviewing ? (
        <div className={styles.cardActions}>
          {candidate !== undefined && !manuscriptOpen
            ? <Button onClick={onOpenManuscript} variant="ghost">{t('openManuscript')}</Button> : null}
          <Button disabled={locked || writing.candidateEdited || !view.actions.includes('reject')} onClick={writing.reject} variant="ghost">{t('discardCandidate')}</Button>
          <Button disabled={locked || writing.candidateEdited || !view.actions.includes('reject')} onClick={onRewrite}>{t('rewrite')}</Button>
        </div>
      ) : null}
    </section>
  )
}
