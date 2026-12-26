/** 底部工具条上方的提示：写作或保存没有成功的原因和处理方式。不放在会话或稿件面板中，放大、收起或窄窗时都能看到。移植 mina StageRunNotices 的位置。 */
import { Button } from '@hua/ui-kit/client'
import { formatMessage, type PlaybooksLocaleKey, type TranslateFn } from './locales.ts'
import { useHandler } from './useHandler.ts'
import type { ManuscriptState } from './useManuscript.ts'
import type { StoppedRun, Writing } from './useWriting.ts'
import styles from './workspace.module.css'

const STOPPED = {
  failed: 'stoppedFailed', interrupted: 'stoppedInterrupted', cancelled: 'stoppedCancelled',
} as const satisfies Record<StoppedRun['state'], PlaybooksLocaleKey>

/**
 * @param props - 焦点步骤的写作与稿件状态。locked 时不能处理稿件冲突。
 * @returns 需要作者知道或处理的情况，没有时不占位置。
 */
export function StageRunNotices({ writing, manuscript, locked, onOpenPrice, t }: {
  readonly writing: Writing
  readonly manuscript: ManuscriptState
  readonly locked: boolean
  readonly onOpenPrice: (model: string) => void
  readonly t: TranslateFn
}) {
  const { failure, stopped } = writing
  const unpriced = failure?.unpriced
  const openPrice = useHandler(() => { onOpenPrice(unpriced ?? '') })
  const keepMine = useHandler(() => { void manuscript.save(true) })
  return (
    <>
      {stopped ? <p className={styles.notice} role="status" title={stopped.code}>{t(STOPPED[stopped.state])}</p> : null}
      {writing.disconnected ? (
        <div className={styles.notice} role="alert">
          <span>{t('writingDisconnected')}</span>
          <Button onClick={writing.reconnect} variant="ghost">{t('retry')}</Button>
        </div>
      ) : null}
      {failure ? (
        <div className={styles.notice} role="alert">
          <span className={styles.noticeError}>{unpriced === undefined ? t(failure.key)
            : formatMessage(t(failure.key), { model: unpriced.slice(unpriced.indexOf('/') + 1) })}</span>
          {unpriced === undefined ? null : <Button onClick={openPrice}>{t('writingPriceSettings')}</Button>}
        </div>
      ) : null}
      {manuscript.failure ? (
        <div className={styles.notice} role="alert">
          <span className={styles.noticeError}>{t(manuscript.failure)}</span>
          <Button onClick={manuscript.retry} variant="ghost">{t('retry')}</Button>
        </div>
      ) : null}
      {manuscript.conflict ? (
        <div className={styles.notice} role="alert">
          <span>{t('draftConflict')}</span>
          <Button disabled={locked} onClick={manuscript.discard}>{t('draftUseLatest')}</Button>
          <Button disabled={locked} onClick={keepMine}>{t('draftKeepMine')}</Button>
        </div>
      ) : null}
    </>
  )
}
