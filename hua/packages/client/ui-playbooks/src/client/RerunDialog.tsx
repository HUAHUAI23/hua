/** 核对本步将要使用的参考，单独确认是否采用上游修改。 */
import { type ChangeEvent, useState } from 'react'
import type { DocumentId } from '@hua/documents/types'
import type { ScriptView } from '@hua/playbooks/types'
import { Button, Dialog, Field, TextArea } from '@hua/ui-kit/client'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { Writing } from './useWriting.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

/**
 * @param props - 当前步骤的实时预览、写作操作和本机草稿检查。
 * @returns 参考版本、附加要求和重跑方式。
 */
export function RerunDialog({ view, step, writing, hasDraft, onClose, disabled, t }: {
  view: ScriptView & { readonly characters?: readonly { readonly id: string; readonly selected: boolean; readonly name: string }[] }
  step: string
  writing: Writing
  hasDraft: (id: DocumentId) => boolean
  onClose: () => void
  disabled: boolean
  t: TranslateFn
}) {
  const [request, setRequest] = useState('')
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
    const change = ref.position && ref.pendingVersion
      ? ' · ' + formatMessage(t('pendingReference'), { version: ref.pendingVersion }) : ''
    return { key: ref.documentId, name: number + (title ?? ref.title) + ' v' + String(ref.version) + change }
  })
  const preview = [
    ...items,
    ...(view.characters ?? []).filter(card => card.selected).map(card => ({
      key: card.id, name: formatMessage(t('rerunCharacter'), { name: card.name, revision: view.revision }),
    })),
  ]
  const start = async (adopt: boolean) => {
    if (!locked && await writing.rerun(request, fromScratch, adopt)) onClose()
  }
  const useAdopted = useHandler(() => { void start(false) })
  const confirm = useHandler(() => { void start(pending) })
  const changeRequest = useHandler((event: ChangeEvent<HTMLTextAreaElement>) => { setRequest(event.target.value) })
  return (
    <Dialog title={formatMessage(t('rerunStep'), { step })} description={t('rerunHint')} size="md"
      testId="rerun-step" t={t} busy={writing.busy} dirty={!!request} onClose={onClose}
      footer={<>
        {pending && <Button disabled={locked} onClick={useAdopted}>{t('useAdopted')}</Button>}
        <Button disabled={locked} variant="primary" onClick={confirm}>
          {t(pending ? 'adoptAndRerun' : 'rerun')}
        </Button>
      </>}>
      {preview.length > 0 && <details className={styles.rerunReferences} open={pending}>
        <summary>{t('runReferences')}<span> · {preview.map(item => item.name).join('、')}</span></summary>
        <ol>{preview.map(item => <li key={item.key}>{item.name}</li>)}</ol>
      </details>}
      <Field label={t('rerunRequest')}>
        <TextArea rows={3} disabled={writing.busy} value={request} onChange={changeRequest} />
      </Field>
      {!!view.checkpoints.length && <label>
        <input type="checkbox" checked={fromScratch} disabled={writing.busy} onChange={event => { setFromScratch(event.target.checked) }} />
        {' '}{t('fromScratch')}
      </label>}
      {local && <p role="alert">{t('unsavedReference')}</p>}
      {writing.failure && <p className={styles.noticeError} role="alert">{t(writing.failure.key)}</p>}
    </Dialog>
  )
}
