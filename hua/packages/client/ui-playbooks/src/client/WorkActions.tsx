/** 作品卡片操作参考 mina ScriptListPage。分集编辑与卡片共用修订检查和确认弹窗。 */
import { useCallback, useState, type ChangeEvent, type MouseEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { MAX_EPISODES, type ScriptChange, type ScriptSummary, type ScriptView } from '@hua/playbooks/types'
import { Button, ConfirmDeleteDialog, Dialog, Field, FormDialog, Notice, ProjectMenu, TextInput } from '@hua/ui-kit/client'
import { mapPlaybookErrorKey, MAX_SCRIPT_TITLE_LENGTH, parseEpisodeInput } from './domain.ts'
import { episodeLabel, formatMessage, type TranslateFn } from './locales.ts'
import { playbooksKeys, type PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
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
      void client.invalidateQueries({ queryKey: playbooksKeys.scriptLists })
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
    if (operation.kind === 'setEpisodeCount') {
      return <ConfirmDeleteDialog {...common} title={formatMessage(t('shrinkEpisodes'), { count: operation.count })}
        testId="confirm-shrink" confirmLabel={t('changeCount')} description={t('shrinkDetail')} onConfirm={save} />
    }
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
      <FormDialog {...common} title={title} submitLabel={t('saveTitle')} testId="edit-title"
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
  const select = useCallback((id: string) => {
    if (id === 'rename') start({ kind: 'rename', title: script.title })
    if (id === 'archive') void submit({ kind: script.archived ? 'unarchive' : 'archive' })
    if (id === 'delete') start({ kind: 'delete' })
  }, [script.archived, script.title, start, submit])
  return (
    <>
      <ProjectMenu label={t('workActions') + ' · ' + script.title} disabled={busy} onSelect={select} items={[
        { id: 'rename', label: t('renameWork') },
        { id: 'archive', label: t(script.archived ? 'unarchiveWork' : 'archiveWork') },
        { id: 'delete', label: t('deleteWork') },
      ]} />
      {dialog ?? (error && <Notice tone="error">{error}</Notice>)}
    </>
  )
}

function EpisodeCountForm({ initial, busy, disabled, gate, t, submit }: {
  initial: number
  busy: boolean
  disabled: boolean
  gate: boolean
  t: TranslateFn
  submit: (count: number) => void
}) {
  const [raw, setRaw] = useState(String(initial))
  const change = useCallback((event: ChangeEvent<HTMLInputElement>) => { setRaw(event.target.value) }, [])
  const count = parseEpisodeInput(raw)
  const valid = count !== undefined && (gate || count !== initial)
  return <form className={styles.episodeForm} onSubmit={event => {
    event.preventDefault()
    if (valid && !busy && !disabled) submit(count)
  }}>
    <label>{t('fieldEpisodes')}
      <TextInput aria-invalid={count === undefined} className={styles.episodeCountInput} disabled={busy || disabled}
        inputMode="numeric" onChange={change} value={raw} />
    </label>
    {count === undefined && <span role="alert">{t('validationEpisodesRange')}</span>}
    <Button busy={busy} disabled={!valid || disabled} type="submit" variant={gate ? 'primary' : 'ghost'}
      data-testid={gate ? 'writing-primary' : 'update-episode-count'}>{t(gate ? 'gateSubmit' : 'changeCount')}</Button>
  </form>
}

/** @param props - 分集前在底栏确认建议集数，成功后进入新阶段。 */
export function EpisodeGate(props: EpisodesProps & { count: number; disabled: boolean }) {
  const { submit, busy, error } = useEdit(props)
  const confirm = useHandler((count: number) => { void submit({ kind: 'setEpisodeCount', count, confirmed: false }) })
  return <>
    {error && <Notice tone="error">{error}</Notice>}
    <EpisodeCountForm initial={props.count} busy={busy} disabled={props.disabled} gate t={props.t}
      submit={confirm} />
  </>
}

/** @param props - 分集作品及更新后的焦点处理。 */
export function EpisodeActions(props: EpisodesProps) {
  const { script, t } = props
  const [open, setOpen] = useState(false)
  const { start, submit, dialog, busy, error } = useEdit(props)
  const resize = useHandler((count: number) => {
    if (count < script.episodes.length) start({ kind: 'setEpisodeCount', count, confirmed: true })
    else void submit({ kind: 'setEpisodeCount', count, confirmed: false })
  })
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
  const running = Boolean(script.activeRun || script.autoWrite?.state === 'running')
  return (
    <>
      <Button disabled={running} onClick={show}>{t('manageEpisodes')}</Button>
      {dialog ?? (open && (
        <Dialog size="lg" title={t('manageEpisodes')} t={t} testId="manage-episodes" onClose={close}
          footer={<Button disabled={busy || running || script.episodes.length >= MAX_EPISODES} onClick={add}>{t('addEpisode')}</Button>}>
          <EpisodeCountForm key={script.revision} initial={script.episodes.length} busy={busy}
            disabled={running} gate={false} t={t} submit={resize} />
          {error && <Notice tone="error">{error}</Notice>}
          {script.episodes.map(({ episode, title }) => (
            <div key={episode} className={styles.episodeRow}>
              <span>{episodeLabel(t, { episode, title })}</span>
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
