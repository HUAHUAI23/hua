/** 作品卡片操作参考 mina ScriptListPage。分集编辑与卡片共用修订检查和确认弹窗。 */
import { useCallback, useState, type ChangeEvent, type MouseEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { ScriptChange, ScriptSummary, ScriptView } from '@hua/playbooks/types'
import { Button, ConfirmDeleteDialog, Dialog, Field, FormDialog, Notice, TextInput } from '@hua/ui-kit/client'
import { mapPlaybookErrorKey, MAX_SCRIPT_TITLE_LENGTH, MAX_WIZARD_EPISODES } from './domain.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import { playbooksKeys, type PlaybooksActions } from './queries.ts'
import styles from './playbooks.module.css'

interface Props {
  readonly script: ScriptSummary
  readonly actions: PlaybooksActions
  readonly t: TranslateFn
}

interface EpisodesProps extends Props {
  readonly script: ScriptView
  readonly onUpdated: (view: ScriptView, removed?: number) => void
}

type Operation = ScriptChange | { kind: 'delete' }

function useEdit(props: Props | EpisodesProps) {
  const { script, actions, t } = props
  const client = useQueryClient()
  const [pending, setPending] = useState<{ operation: Operation; revision: number }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const close = useCallback(() => {
    setPending(undefined)
    setError(undefined)
  }, [])
  const start = useCallback((operation: Operation) => {
    setPending({ operation, revision: script.revision })
    setError(undefined)
  }, [script.revision])
  const submit = useCallback(async (operation: Operation, expectedRevision = script.revision) => {
    if (busy) return
    setBusy(true)
    const edit = { scriptId: script.id, expectedRevision }
    try {
      if (operation.kind === 'delete') await actions.removeScript(edit)
      else {
        const view = await actions.updateScript(edit, operation)
        if ('onUpdated' in props) props.onUpdated(view, operation.kind === 'deleteEpisode' ? operation.episode : undefined)
      }
      close()
    } catch (cause) {
      setError(t(mapPlaybookErrorKey(cause)))
    } finally {
      setBusy(false)
      void client.invalidateQueries({ queryKey: playbooksKeys.scripts(script.scope) })
    }
  }, [actions, busy, client, close, props, script, t])
  const save = useCallback(() => {
    if (pending) void submit(pending.operation, pending.revision)
  }, [pending, submit])
  const changeTitle = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const title = event.target.value
    setPending(current => current && 'title' in current.operation
      ? { ...current, operation: { ...current.operation, title } } : current)
  }, [])

  function dialog() {
    if (!pending) return null
    const { operation } = pending
    const common = { t, busy, error, onClose: close }
    if (operation.kind === 'delete' || operation.kind === 'deleteEpisode') {
      const title = operation.kind === 'delete'
        ? formatMessage(t('deleteWorkPrompt'), { title: script.title })
        : formatMessage(t('deleteEpisodePrompt'), { episode: operation.episode, title: 'onUpdated' in props ? props.script.episodes[operation.episode - 1]?.title ?? '' : '' })
      return <ConfirmDeleteDialog {...common} title={title} testId="confirm-delete" confirmLabel={t('deleteWork')}
        description={t(operation.kind === 'delete' ? 'deleteWorkDetail' : 'deleteEpisodeDetail')} onConfirm={save} />
    }
    if (!('title' in operation)) return null
    const title = t(operation.kind === 'rename' ? 'renameWork' : operation.kind === 'renameEpisode' ? 'renameEpisode' : 'addEpisode')
    return (
      <FormDialog {...common} title={title} size="sm" submitLabel={t('saveTitle')} testId="edit-title"
        submitDisabled={!operation.title.trim()} onSubmit={save}>
        <Field label={t(operation.kind === 'rename' ? 'fieldTitle' : 'episodeTitle')}>
          <TextInput data-modal-autofocus="" value={operation.title} disabled={busy} maxLength={MAX_SCRIPT_TITLE_LENGTH}
            onChange={changeTitle} />
        </Field>
      </FormDialog>
    )
  }
  return { start, submit, busy, error, dialog: dialog() }
}

/** @param props - 列表项及操作。 */
export function WorkActions(props: Props) {
  const { script, t } = props
  const { start, submit, busy, error, dialog } = useEdit(props)
  const rename = useCallback(() => { start({ kind: 'rename', title: script.title }) }, [script.title, start])
  const archive = useCallback(() => { void submit({ kind: script.archived ? 'unarchive' : 'archive' }) }, [script.archived, submit])
  const remove = useCallback(() => { start({ kind: 'delete' }) }, [start])
  return (
    <>
      <div className={styles.cardActions}>
        <Button disabled={busy} onClick={rename}>{t('renameWork')}</Button>
        <Button disabled={busy} onClick={archive}>
          {t(script.archived ? 'unarchiveWork' : 'archiveWork')}
        </Button>
        <Button disabled={busy} onClick={remove}>{t('deleteWork')}</Button>
      </div>
      {dialog ?? (error && <Notice tone="error">{error}</Notice>)}
    </>
  )
}

/** @param props - 分集作品及更新后的焦点处理。 */
export function EpisodeActions(props: EpisodesProps) {
  const { script, t } = props
  const [open, setOpen] = useState(false)
  const { start, dialog } = useEdit(props)
  const show = useCallback(() => { setOpen(true) }, [])
  const close = useCallback(() => { setOpen(false) }, [])
  const add = useCallback(() => {
    start({ kind: 'addEpisode', title: formatMessage(t('episodeDefaultTitle'), { episode: script.episodes.length + 1 }) })
  }, [script.episodes.length, start, t])
  const rename = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const item = script.episodes[Number(event.currentTarget.value) - 1]
    if (item) start({ kind: 'renameEpisode', episode: item.episode, title: item.title })
  }, [script.episodes, start])
  const remove = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    start({ kind: 'deleteEpisode', episode: Number(event.currentTarget.value), confirmed: true })
  }, [start])
  return (
    <>
      <Button onClick={show}>{t('manageEpisodes')}</Button>
      {dialog ?? (open && (
        <Dialog title={t('manageEpisodes')} t={t} testId="manage-episodes" onClose={close}
          footer={<Button disabled={script.episodes.length >= MAX_WIZARD_EPISODES} onClick={add}>{t('addEpisode')}</Button>}>
          {script.episodes.map(({ episode, title }) => (
            <div key={episode} className={styles.episodeRow}>
              <span>{formatMessage(t('episodeNumberLabel'), { episode })} · {title}</span>
              <Button value={episode} onClick={rename}>{t('renameWork')}</Button>
              <Button disabled={script.episodes.length === 1}
                value={episode} onClick={remove}>{t('deleteWork')}</Button>
            </div>
          ))}
        </Dialog>
      ))}
    </>
  )
}
