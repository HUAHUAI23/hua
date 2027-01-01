/** 作品备注随修订更新。用户尚未保存的输入需要与助手的修改对照。 */
import { useEffect, useState, type ChangeEvent } from 'react'
import { Button, Field, Notice, TextArea } from '@hua/ui-kit/client'
import { MAX_CREATIVE_NOTES_LENGTH, type ScriptView } from '@hua/playbooks/types'
import { StepPreview } from './StepPreview.tsx'
import { mapPlaybookErrorKey } from './domain.ts'
import type { TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

// 关闭确认会替换操作栏。确认期间停止计时，避免点「放弃」前自动保存。
function NotesStatus({ text, enabled, save, label }: {
  text: string
  enabled: boolean
  save: () => Promise<void>
  label: string
}) {
  useEffect(() => {
    if (!enabled) return
    const timer = window.setTimeout(() => { void save() }, 600)
    return () => { window.clearTimeout(timer) }
  }, [enabled, text, save])
  return <span className={styles.muted} role="status">{label}</span>
}

/**
 * @param props - 当前作品、写入限制和刷新入口。
 * @returns 备注编辑区、操作栏及故事资料窗口的保存状态。
 */
export function useCreativeNotes({ view, actions, locked, reload, t }: {
  view: ScriptView
  actions: PlaybooksActions
  locked: boolean
  reload: () => void
  t: TranslateFn
}) {
  const [saved, setSaved] = useState(view)
  const [text, setText] = useState(view.creativeNotes ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ReturnType<typeof mapPlaybookErrorKey>>()
  const [preview, setPreview] = useState(false)
  const [composing, setComposing] = useState(false)
  const [conflict, setConflict] = useState(false)
  const latest = saved.creativeNotes ?? ''
  const dirty = text.trim() !== latest || conflict
  if (!busy && !composing && view.revision > saved.revision) {
    const incoming = view.creativeNotes ?? ''
    setSaved(view)
    if (!dirty) setText(incoming)
    setConflict(dirty && text.trim() !== incoming && (conflict || incoming !== latest))
    setError(undefined)
  }
  const stage = view.method.stages.find(item => item.id === view.focus.stageId)
  const step = stage?.steps.find(item => item.id === view.focus.stepId)
  const save = useHandler(async (replace = false) => {
    if (busy || locked || composing || !dirty || conflict !== replace) return
    setBusy(true)
    setError(undefined)
    try {
      const next = await actions.updateScript({ scriptId: view.id, expectedRevision: saved.revision },
        { kind: 'setCreativeNotes', text })
      setConflict(false)
      setSaved(next)
      reload()
    } catch (cause) {
      const key = mapPlaybookErrorKey(cause)
      setError(key)
      if (key === 'errorRevisionConflict') reload()
    } finally {
      setBusy(false)
    }
  })
  const toggle = useHandler(() => { setPreview(value => !value) })
  const retry = useHandler(() => {
    if (error === 'errorRevisionConflict') reload()
    else void save()
  })
  const acceptLatest = useHandler(() => {
    setConflict(false)
    setText(latest)
    setError(undefined)
  })
  const replaceLatest = useHandler(() => { void save(true) })
  const startComposition = useHandler(() => { setComposing(true) })
  const endComposition = useHandler(() => { setComposing(false) })
  const changeNotes = useHandler((event: ChangeEvent<HTMLTextAreaElement>) => {
    setText(event.target.value)
    if (event.target.value.trim() === latest) { setConflict(false); setError(undefined) }
  })
  const footer = <>
    <NotesStatus text={text} save={save} enabled={dirty && !busy && !locked && !composing && !conflict && !error}
      label={busy ? t('draftUnsavedHint') : dirty ? t('draftUnsaved') : t('draftSaved')} />
    {error && !conflict && <Button onClick={retry} disabled={locked || busy}>{t(error === 'errorRevisionConflict' ? 'detailReload' : 'retry')}</Button>}
    {stage && step && <Button onClick={toggle}>{t(preview ? 'creativeNotes' : 'stepPreview')}</Button>}
  </>
  const body = <>
    <p className={styles.muted}>{t('notesHint')}</p>
    {conflict && <>
      <Notice tone="error">{t('notesConflict')}</Notice>
      <Field label={t('notesLatest')}>
        <TextArea aria-label={t('notesLatest')} rows={3} readOnly value={latest} />
      </Field>
      <div className={styles.cardActions}>
        <Button onClick={acceptLatest} disabled={busy}>{t('draftUseLatest')}</Button>
        <Button onClick={replaceLatest} disabled={locked || busy}>{t('notesReplace')}</Button>
      </div>
    </>}
    {error && !conflict && <Notice tone="error">{t(error)}</Notice>}
    {preview && stage && step
      ? <StepPreview method={view.method} stage={stage} step={step} creativeNotes={text.trim()} t={t} />
      : <Field label={t('creativeNotes')} hint={`${String(text.length)} / ${String(MAX_CREATIVE_NOTES_LENGTH)}`}>
        <TextArea aria-label={t('creativeNotes')} data-modal-autofocus="" rows={7} readOnly={locked || busy}
          maxLength={MAX_CREATIVE_NOTES_LENGTH} value={text} placeholder={t('notesPlaceholder')}
          onCompositionStart={startComposition} onCompositionEnd={endComposition}
          onChange={changeNotes} />
      </Field>}
  </>
  return { body, footer, busy, dirty, save, preview, toggle }
}
