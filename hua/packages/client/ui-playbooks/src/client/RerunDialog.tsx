/** 核对本步将要使用的参考，单独确认是否采用上游修改。 */
import { type ChangeEvent, useState } from 'react'
import type { DocumentId } from '@hua/documents/types'
import type { ScriptView } from '@hua/playbooks/types'
import { Button, Dialog, Field, TextArea } from '@hua/ui-kit/client'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { ResumeSource, Writing } from './useWriting.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

export interface RerunOptions {
  readonly source?: ResumeSource
  readonly draft?: { text: string; clear: () => void } | undefined
}

/**
 * @param props - 当前步骤的实时预览、写作操作和本机草稿检查。
 * @returns 参考版本、附加要求和重跑方式。
 */
export function RerunDialog({ options, view, step, writing, hasDraft, onClose, disabled, t }: {
  options: RerunOptions
  view: ScriptView
  step: string
  writing: Writing
  hasDraft: (id: DocumentId) => boolean
  onClose: () => void
  disabled: boolean
  t: TranslateFn
}) {
  const [request, setRequest] = useState(options.draft?.text ?? '')
  const retry = options.source && 'retryFrom' in options.source
  const resume = options.source && 'continueFrom' in options.source
  const [fromScratch, setFromScratch] = useState(false)
  const references = view.references ?? []
  const pending = references.some(ref => ref.position && ref.pendingVersion)
  const local = references.some(ref => ref.position && hasDraft(ref.documentId))
  const locked = disabled || writing.busy || !view.referenceKey || local
  const items = references.map(ref => {
    const episode = ref.position?.episode
    const number = episode ? formatMessage(t('episodeNumberLabel'), { episode }) + ' · ' : ''
    const title = ref.position ? view.method.stages.find(stage => stage.id === ref.position.stageId)
      ?.steps.find(item => item.id === ref.position.stepId)?.title : undefined
    const pendingVersion = ref.position && ref.pendingVersion
    const version = pendingVersion
      ? formatMessage(t('pendingReference'), { current: ref.version, version: pendingVersion }) : 'v' + String(ref.version)
    return { key: ref.documentId, name: number + (title ?? ref.title), version, changed: !!pendingVersion }
  })
  const preview = [
    ...items,
    ...(view.characters ?? []).filter(card => card.selected).map(card => ({
      key: card.id, name: card.name, version: '', changed: false,
    })),
  ]
  const start = async (adopt: boolean) => {
    if (!locked && await writing.rerun(request, fromScratch, adopt, options.source)) {
      options.draft?.clear()
      onClose()
    }
  }
  const useAdopted = useHandler(() => { void start(false) })
  const confirm = useHandler(() => { void start(pending) })
  const changeRequest = useHandler((event: ChangeEvent<HTMLTextAreaElement>) => { setRequest(event.target.value) })
  return (
    <Dialog title={formatMessage(t('rerunStep'), { step })} description={t('rerunHint')} size="md"
      testId="rerun-step" t={t} busy={writing.busy} dirty={!!request} onClose={onClose}
      footer={<>
        {pending && <Button disabled={locked} onClick={useAdopted}>{t('useAdopted')}</Button>}
        {(!pending || !view.activeRun) && <Button disabled={locked} variant="primary" onClick={confirm}>
          {t(pending ? (resume ? 'adoptAndContinue' : retry ? 'adoptAndRetry' : 'adoptAndRerun')
            : resume ? 'continueWritten' : retry ? 'retry' : 'rerun')}
        </Button>}
      </>}>
      {preview.length > 0 && <details className={styles.rerunReferences} open={pending || view.referencesConfirmed === false}>
        <summary>{t('runReferences')}<span> · {preview.map(item => [item.name, item.version].filter(Boolean).join(' ')).join('、')}</span></summary>
        <ul>{preview.map(item => <li key={item.key} data-changed={item.changed}>
          <span>{item.name}</span>{item.version && <span>{item.version}</span>}
        </li>)}</ul>
      </details>}
      {pending && view.activeRun && <p>{t('discardBeforeAdopting')}</p>}
      {!retry && <Field label={t('rerunRequest')}>
        <TextArea rows={3} disabled={writing.busy} value={request} onChange={changeRequest} />
      </Field>}
      {!options.source && !view.activeRun && !!view.checkpoints.length && <label>
        <input type="checkbox" checked={fromScratch} disabled={writing.busy} onChange={event => { setFromScratch(event.target.checked) }} />
        {' '}{t('fromScratch')}
      </label>}
      {local && <p role="alert">{t('unsavedReference')}</p>}
      {writing.failure && <p className={styles.noticeError} role="alert">{t(writing.failure.key)}</p>}
    </Dialog>
  )
}
