/** 会话输入框上方的写作卡：说明这一步写什么，显示进度，收集修改意见。确认与失败提示在工作区底部。移植 mina SessionPanel 的写作状态。 */
import { useRef, useState } from 'react'
import { extractMarkdownPlainText, IconLoadingOutlineRegular, IconPaperclipOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from '@hua/ui-kit/client'
import type { ScriptView } from '@hua/playbooks/types'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { StepItem } from './progress.ts'
import type { Writing } from './useWriting.ts'
import { readWritingAttachment } from './writingAttachment.ts'
import styles from './workspace.module.css'

/**
 * @param props - 当前步骤、写作状态和本轮要求。要求只随下一次写作发送。
 * @returns 写作卡。已采用时只显示修改意见框。
 */
export function WritingCard({ view, step, writing, request, disabled, manuscriptOpen, onRequest, onOpenManuscript, onRewrite, onSend, model, t }: {
  readonly view: ScriptView
  readonly step: StepItem | undefined
  readonly writing: Writing
  readonly request: string
  readonly disabled: boolean
  readonly manuscriptOpen: boolean
  readonly onRequest: (request: string) => void
  readonly onOpenManuscript: () => void
  readonly model: string | undefined
  readonly onSend: () => void
  readonly onRewrite: () => void
  readonly t: TranslateFn
}) {
  const file = useRef<HTMLInputElement>(null)
  const [reading, setReading] = useState(false)
  const [fileError, setFileError] = useState(false)
  if (!step) return null
  const { candidate, progress } = writing
  const stage = view.method.stages.find(item => item.id === view.focus.stageId)
  const locked = disabled || writing.busy || reading
  const reviewing = step.status === 'review'
  const writable = view.actions.includes('estimate')

  const done = step.status === 'done'
  const canSend = reviewing ? view.actions.includes('adopt') && !!candidate?.trim() : writable
  const attach = async (input: HTMLInputElement) => {
    const source = input.files?.[0]
    input.value = ''
    if (!source) return
    setReading(true)
    setFileError(false)
    try {
      const text = await readWritingAttachment(source)
      if (file.current === input) onRequest([request, text].filter(Boolean).join('\n\n'))
    } catch (_unreadableFile) {
      setFileError(true)
    } finally {
      setReading(false)
    }
  }
  const composer = (
    <div className={styles.request}>
      <textarea
        aria-label={t('requestLabel')}
        className={styles.requestInput}
        data-testid="writing-request"
        disabled={locked}
        onChange={event => { onRequest(event.target.value) }}
        placeholder={t(done || reviewing || step.status === 'redo' ? 'requestRewrite' : 'requestWrite')}
        rows={3}
        value={request}
      />
      <div className={styles.requestTools}>
        <input hidden type="file" accept=".txt,.md,.markdown" ref={file} disabled={locked}
          onChange={event => { void attach(event.currentTarget) }} />
        <button type="button" className={styles.iconButton} disabled={locked} title={t('supplementFile')}
          aria-label={t('supplementFile')} onClick={() => file.current?.click()}>
          <IconPaperclipOutlineRegular aria-hidden="true" size={16} />
        </button>
        <span className={styles.requestModel} title={model}>{model || t('sessionModel')}</span>
        <Button disabled={locked || !canSend || !request.trim()} onClick={onSend} variant="primary">{t('sendRevision')}</Button>
      </div>
      {fileError ? <p role="alert">{t('errorAttachment')}</p> : null}
    </div>
  )
  if (done) return writable ? <div className={styles.doneRequest}>{composer}</div> : null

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

      {step.status === 'ready'
        ? <p className={styles.muted}>{(step.no === 1 && stage?.openingMessage) || t('cardReady')}</p> : null}
      {step.status === 'redo' ? <p className={styles.muted}>{t('cardRedo')}</p> : null}
      {step.status === 'edited' ? <p className={styles.muted}>{t('cardEdited')}</p> : null}
      {step.status === 'waiting' ? <p className={styles.muted}>{t('cardWaiting')}</p> : null}
      {step.status === 'unknown' ? <p className={styles.muted}>{t('cardUnknown')}</p> : null}

      {candidate !== undefined && !manuscriptOpen ? <pre className={styles.excerpt} data-testid="candidate-excerpt">{extractMarkdownPlainText(candidate)}</pre> : null}
      {reviewing && view.changes.length > 0 ? <p className={styles.muted} role="status">{t('cardOutdated')}</p> : null}
      {reviewing && candidate === undefined && !writing.disconnected ? <p className={styles.muted} role="status">{t('writingUnavailable')}</p> : null}

      {writable || reviewing ? (
        <>
          {composer}
          {reviewing ? (
            <div className={styles.cardActions}>
              {candidate !== undefined && !manuscriptOpen
                ? <Button onClick={onOpenManuscript} variant="ghost">{t('openManuscript')}</Button> : null}
              <Button disabled={locked || writing.candidateEdited || !view.actions.includes('reject')} onClick={writing.reject} variant="ghost">{t('discardCandidate')}</Button>
              <Button disabled={locked || writing.candidateEdited || !view.actions.includes('reject')} onClick={onRewrite}>{t('rewrite')}</Button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
