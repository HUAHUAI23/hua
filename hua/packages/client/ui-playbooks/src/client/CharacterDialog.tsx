/** 参照 mina ScriptCastPanel，人物和本步选择均来自当前作品的修订。 */
import { useState, type ChangeEvent } from 'react'
import { IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, Dialog, Field, Notice, Select, TextArea, TextInput, ToolbarButton } from '@hua/ui-kit/client'
import type { CharacterField, CharacterId, CharacterSync, ScriptChange, ScriptView, WorkCharacter } from '@hua/playbooks/types'
import { mapPlaybookErrorKey } from './domain.ts'
import { useHistoryRows } from './history.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

const fields = ['goal', 'personality', 'relationships', 'address'] as const
const keys = ['name', ...fields] as const
const labels = { goal: 'castGoal', personality: 'castPersonality', relationships: 'castRelationships', address: 'castAddress' } as const
const reasons = {
  model_unavailable: 'castNoModel', budget_exceeded: 'autoWriteReasonBudget', budget_unavailable: 'autoWriteReasonBudgetUnavailable',
  not_started: 'castFailed', invalid_result: 'castInvalid', chain_failed: 'castFailed', outcome_unknown: 'castUnknown',
} as const

type Values = Record<CharacterField | 'name', string>
type Mode =
  | { kind: 'edit'; original?: WorkCharacter; values: Values }
  | { kind: 'merge'; card: WorkCharacter; target?: CharacterId; revision: number }
  | { kind: 'delete'; card: WorkCharacter; revision: number }

interface Props {
  view: ScriptView
  locked: boolean
  actions: PlaybooksActions
  reload: () => void
  onClose: () => void
  t: TranslateFn
}

function statusText(job: CharacterSync, t: TranslateFn) {
  if (job.state === 'pending') return t('castPending')
  if (job.state === 'unknown') return t('castUnknown')
  return t(job.reason ? reasons[job.reason] : 'castFailed')
}

function changes({ values, original }: Extract<Mode, { kind: 'edit' }>) {
  const patch: Partial<Values> = {}
  for (const key of keys) {
    const text = values[key].trim()
    if (text !== (original?.[key] ?? '')) patch[key] = text
  }
  return patch
}

/** @param props - 当前作品、写入状态和刷新操作。
 * @returns 人物列表、设定卡与整理进度。
 */
export function CharacterDialog({ view, locked, actions, reload, onClose, t }: Props) {
  const [search, setSearch] = useState('')
  const [selected, select] = useState<CharacterId>()
  const [mode, setMode] = useState<Mode>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const cards = view.characters ?? []
  const jobs = view.characterSync ?? []
  const query = search.trim().toLowerCase()
  const visible = cards.filter(item => [item.name, ...fields.map(key => item[key])].some(text => text.toLowerCase().includes(query)))
  const current = visible.find(item => item.id === selected) ?? visible[0]
  const disabled = locked || busy
  const blocked = disabled || !!mode
  const canSelect = view.focus.episode !== null || !view.method.stages.find(stage => stage.id === view.focus.stageId)
    ?.steps.some(step => step.id === view.focus.stepId && step.scope === 'episode')

  function switchMode(next?: Mode) {
    setMode(next)
    setError('')
  }

  const submit = useHandler(async (change: ScriptChange) => {
    if (disabled) return
    setBusy(true)
    setError('')
    try {
      const next = await actions.updateScript({ scriptId: view.id, expectedRevision: view.revision }, change)
      if (change.kind === 'addCharacter' || change.kind === 'editCharacter' || change.kind === 'mergeCharacters') {
        select(change.kind === 'mergeCharacters' ? change.keep : change.kind === 'editCharacter' ? change.id : next.characters?.at(-1)?.id)
        setSearch('')
      }
      switchMode()
    } catch (cause) {
      const key = mapPlaybookErrorKey(cause)
      setError(t(key === 'errorRequestConflict' && mode?.kind === 'edit' ? 'castDuplicate'
        : key === 'errorMissingInput' && mode?.kind === 'merge' ? 'castTooLong' : key))
    } finally {
      reload()
      setBusy(false)
    }
  })

  function toggle(card: WorkCharacter) {
    const ids = cards.filter(item => item === card ? !item.selected : item.selected).map(item => item.id)
    void submit({ kind: 'selectCharacters', position: view.focus, ids })
  }

  function edit(card?: WorkCharacter) {
    switchMode(card ? { kind: 'edit', original: card, values: card }
      : { kind: 'edit', values: { name: '', goal: '', personality: '', relationships: '', address: '' } })
  }

  const add = useHandler(() => { edit() })
  const modify = useHandler(() => { if (current) edit(current) })
  const cancelEdit = useHandler(() => { switchMode() })
  const filter = useHandler((event: ChangeEvent<HTMLInputElement>) => {
    setSearch(event.target.value)
    setError('')
  })
  const changeValue = useHandler((event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (mode?.kind !== 'edit') return
    setMode({ ...mode, values: { ...mode.values, [event.target.name]: event.target.value } })
    setError('')
  })
  const chooseTarget = useHandler((id: CharacterId | '') => {
    if (id && mode?.kind === 'merge') switchMode({ ...mode, target: id })
  })
  const startMerge = useHandler(() => {
    if (current) switchMode({ kind: 'merge', card: current, revision: view.revision })
  })
  const startDelete = useHandler(() => {
    if (current) switchMode({ kind: 'delete', card: current, revision: view.revision })
  })
  const confirm = useHandler(() => {
    if (mode?.kind === 'edit') {
      const patch = changes(mode)
      void submit(mode.original ? { kind: 'editCharacter', id: mode.original.id, patch }
        : { kind: 'addCharacter', profile: { ...patch, name: mode.values.name.trim() } })
    } else if (mode?.kind === 'delete') {
      void submit({ kind: 'deleteCharacter', id: mode.card.id })
    } else if (mode?.target) {
      void submit({ kind: 'mergeCharacters', remove: mode.card.id, keep: mode.target })
    }
  })

  const sidebar = <aside className={styles.materialLibrary} aria-label={t('characterStage')}>
    <TextInput aria-label={t('castSearch')} placeholder={t('castSearch')} value={search} disabled={!!mode || busy}
      onChange={filter} />
    <section>
      <div className={styles.materialHeading}>
        <h4>{t(canSelect ? 'castReference' : 'characterStage')}</h4>
        <ToolbarButton label={t('castAdd')} className={styles.materialAdd} disabled={blocked} onClick={add}>
          <IconPlusOutlineRegular aria-hidden="true" size={16} />
        </ToolbarButton>
      </div>
      <ul className={styles.materials}>
        {visible.map(item => <li key={item.id}>
          {canSelect && <input type="checkbox" aria-label={formatMessage(t('castUse'), { name: item.name })}
            checked={item.selected} disabled={blocked} onChange={() => { toggle(item) }} />}
          <button type="button" className={styles.materialName} aria-pressed={current === item && !mode}
            disabled={!!mode || busy} onClick={() => { select(item.id); setError('') }}>
            <span>{item.name}{item.differences.length > 0 && <span className={styles.muted}>{t('castCheck')}</span>}</span>
          </button>
        </li>)}
      </ul>
    </section>
  </aside>

  const cancel = <Button disabled={busy} onClick={cancelEdit}>{t('cancel')}</Button>
  let body
  let footer
  let dirty = false
  if (mode?.kind === 'edit') {
    const { values, original } = mode
    const patch = changes(mode)
    const latest = cards.find(item => item.id === original?.id)
    const conflict = original && (!latest || keys.some(key => key in patch && latest[key] !== original[key]))
    dirty = Object.keys(patch).length > 0
    const name = values.name.trim()
    body = <>
      {conflict && <Notice tone="error">{t('castChanged')}</Notice>}
      <Field label={t('castName')}><TextInput name="name" maxLength={120} value={values.name} disabled={busy}
        onChange={changeValue} /></Field>
      {fields.map(key => <Field key={key} label={t(labels[key])}>
        <TextArea name={key} rows={2} maxLength={4000} value={values[key]} disabled={busy}
          onChange={changeValue} />
      </Field>)}
    </>
    footer = <>{cancel}<Button variant="primary" disabled={disabled || !dirty || !name || conflict} onClick={confirm}>{t('saveTitle')}</Button></>
  } else if (mode) {
    const { card, revision } = mode
    const stale = revision !== view.revision
    const target = mode.kind === 'merge' ? mode.target : undefined
    body = <>
      {stale && <Notice tone="error">{t('errorRevisionConflict')}</Notice>}
      <p>{formatMessage(t(mode.kind === 'delete' ? 'castRemoveHint' : 'castMergeHint'), { name: card.name })}</p>
      {mode.kind === 'merge' && <Field label={t('castKeepName')}>
        <Select value={mode.target ?? ''} placeholder={t('castChoose')} disabled={disabled || stale}
          options={cards.filter(item => item.id !== card.id).map(item => ({ value: item.id, label: item.name }))}
          onChange={chooseTarget} />
      </Field>}
    </>
    footer = <>{cancel}{mode.kind === 'delete'
      ? <Button variant="danger" disabled={disabled || stale} onClick={confirm}>{t('methodDelete')}</Button>
      : <Button variant="primary" disabled={disabled || stale || !target}
          onClick={confirm}>{t('castMerge')}</Button>}</>
  } else if (current) {
    body = <Profile card={current} disabled={disabled} submit={submit} t={t} />
    footer = <>
      <Button variant="ghost" disabled={disabled} onClick={startDelete}>{t('methodDelete')}</Button>
      {cards.length > 1 && <Button disabled={disabled} onClick={startMerge}>{t('castMerge')}</Button>}
      <Button variant="primary" disabled={disabled} onClick={modify}>{t('editCopy')}</Button>
    </>
  } else {
    body = <p className={styles.castEmpty}>{t(cards.length ? 'castNoMatch' : 'castEmpty')}</p>
  }

  const title = mode?.kind === 'edit' ? t(mode.original ? 'castEdit' : 'castAdd')
    : mode ? t(mode.kind === 'merge' ? 'castMerge' : 'castRemove') : current?.name ?? t('characterStage')
  return <Dialog title={t('characterStage')} testId="writing-characters" size="lg" t={t} busy={busy} dirty={dirty}
    footer={footer} onClose={onClose}>
    <div className={styles.castLayout}>
      {sidebar}
      <div className={styles.materialEditor} key={mode?.kind ?? current?.id}>
        <strong className={styles.castName}>{title}</strong>
        {error && <Notice tone="error">{error}</Notice>}
        {locked && <Notice>{t('materialsLocked')}</Notice>}
        {!!jobs.length && <Jobs jobs={jobs} view={view} actions={actions} reload={reload} submit={submit} t={t}
          disabled={blocked || jobs.some(item => item.state === 'pending')} />}
        {body}
      </div>
    </div>
  </Dialog>
}

interface CardActions {
  disabled: boolean
  submit: (change: ScriptChange) => Promise<void>
  t: TranslateFn
}

function Jobs({ jobs, view, actions, reload, t, ...props }: CardActions & Pick<Props, 'view' | 'actions' | 'reload'> & {
  jobs: readonly CharacterSync[]
}) {
  const { history, rows } = useHistoryRows(actions, view, t)
  const refresh = useHandler(() => { reload(); void history.refetch() })
  const drafts = new Map(rows.map(row => [row.id, row]))
  if (history.isPending) return <p role="status">{t('detailLoading')}</p>
  const statuses = []
  for (const job of jobs) {
    const row = drafts.get(job.checkpointId)
    if (history.isError || !row || row.documentId !== job.documentId || row.version !== job.version) {
      return <Notice tone="error">{t('castDraftUnavailable')} <Button onClick={refresh}>{t('detailReload')}</Button></Notice>
    }
    const draft = [row.heading, row.step, `v${job.version}`].join(' · ')
    statuses.push(<Job key={job.checkpointId} job={job} draft={draft} t={t} {...props} />)
  }
  return statuses
}

function Job({ job, draft, disabled, submit, t }: CardActions & { job: CharacterSync; draft: string }) {
  const retry = useHandler(() => { void submit({ kind: 'retryCharacters', checkpointId: job.checkpointId }) })
  return <div className={styles.materialUpload} role="status">
    <span>{draft}<br />{statusText(job, t)}</span>
    {job.state === 'failed' && <Button disabled={disabled} aria-label={t('retry') + ' · ' + draft} onClick={retry}>{t('retry')}</Button>}
  </div>
}

function Profile({ card, disabled, submit, t }: CardActions & { card: WorkCharacter }) {
  const resolve = useHandler((event: React.MouseEvent<HTMLButtonElement>) => {
    const { name, value } = event.currentTarget
    void submit({ kind: 'editCharacter', id: card.id, patch: { [name]: value } })
  })
  return <dl className={styles.castProfile}>
    {fields.map(field => {
      const source = card.sources[field]
      const differences = card.differences.filter(item => item.field === field)
      return <div key={field}>
        <dt>{t(labels[field])}{card.edited.includes(field) && <small> · {t('castEdited')}</small>}</dt>
        <dd>
          {!differences.length && <p>{card[field] || t('castUnset')}</p>}
          {differences.map((item, index) => <section className={styles.castComparison} key={index}>
            <div><strong>{t('castCurrent')}</strong><p>{card[field] || t('castUnset')}</p></div>
            <div><strong>{t('castSuggestion')}</strong><p>{item.proposed}</p></div>
            <small className={styles.muted}>{t('castSource')} · v{item.version} · {item.quote}</small>
            <div className={styles.castActions}>
              <Button disabled={disabled} name={field} value={card[field]} onClick={resolve}>{t('keepCurrent')}</Button>
              <Button disabled={disabled} name={field} value={item.proposed} onClick={resolve}>{t('castAccept')}</Button>
            </div>
          </section>)}
          {source && <details><summary>{t('castSource')} · v{source.version}</summary>{source.quote}</details>}
        </dd>
      </div>
    })}
  </dl>
}
