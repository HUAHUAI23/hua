/** 参照 mina ScriptSyncDialog。Host 决定稿件顺序和当前待办，只有作者操作才派发写作。 */
import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import { brandString } from '@deepseek-ai/dsh-brand'
import { IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { uuidv7 } from '@hua/ids'
import type { AffectedDraft, CheckpointId, DraftChange, DraftDecision, RequestId, ScriptView } from '@hua/playbooks/types'
import { buildVersionDiff, type TranslateFn as DocumentCopy } from '@hua/ui-documents/client'
import { Button, Dialog } from '@hua/ui-kit/client'
import { Comparison } from './ChangeCard.tsx'
import { mapPlaybookErrorKey } from './domain.ts'
import { formatMessage, type PlaybooksLocaleKey, type TranslateFn } from './locales.ts'
import type { PlaceStore } from './place.ts'
import { samePosition } from './progress.ts'
import type { PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

interface Props {
  readonly actions: PlaybooksActions
  readonly view: ScriptView
  readonly place: PlaceStore
  readonly disabled: boolean
  readonly reload: () => void
  readonly t: TranslateFn
  readonly documentCopy: DocumentCopy
}

/** @param props - 作品最新快照与写作入口。
 * @returns 步骤条右侧的待更新数量和按需打开的清单。
 */
export function DraftUpdates(props: Props) {
  const [open, setOpen] = useState(false)
  const show = useHandler(() => { setOpen(true) })
  const close = useHandler(() => { setOpen(false) })
  const drafts = props.view.affectedDrafts
  if (!drafts?.length) return null
  return <>
    <Button aria-haspopup="dialog" onClick={show}>
      <IconRefreshOutlineRegular aria-hidden="true" size={16} />
      {formatMessage(props.t('updateCount'), { count: drafts.length })}
    </Button>
    {open && <UpdateDialog {...props} drafts={drafts} close={close} />}
  </>
}

function draftLabel({ position, title }: AffectedDraft, view: ScriptView, t: TranslateFn) {
  if (position.episode === null) return title
  const stage = view.method.stages.find(item => item.id === position.stageId)
  const step = stage?.steps.find(item => item.id === position.stepId)
  return step ? formatMessage(t('episodeOption'), { episode: position.episode, title: step.title }) : title
}

function causeLabel(change: AffectedDraft['changes'][number], t: TranslateFn) {
  const reason = change.deletedEpisode ? t('basisDeletedEpisode') : change.removedMaterial ? t('updateRemoved')
    : change.currentVersion === null ? t('updateBlocked') : 'v' + String(change.version) + ' → v' + String(change.currentVersion)
  return change.title + ' · ' + reason
}

function UpdateDialog({ actions, view, place, reload, disabled, t, documentCopy, drafts, close }: Props & {
  drafts: readonly AffectedDraft[], close: () => void
}) {
  const { id, activeRun: run, pendingSync: pending } = view
  const head = drafts.find(item => item.checkpointId === pending?.[0])
  const current = head && run && samePosition(head.position, run.position) ? run : undefined
  const reviewing = current?.state === 'awaiting_checkpoint'
  const [selection, select] = useState<ReadonlySet<CheckpointId>>()
  const unsaved = useSyncExternalStore(place.subscribe, () => place.read().drafts)
  const selected = selection ?? new Set(pending ?? drafts.map(item => item.checkpointId))
  const chosen = drafts.filter(item => selected.has(item.checkpointId))
  const [error, report] = useState<PlaybooksLocaleKey>()
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const locked = disabled || busy
  const detail = useQuery({
    queryKey: ['hua', 'playbooks', 'updates', id, view.revision, head?.checkpointId, run?.id, run?.state],
    enabled: !!head && (!run || reviewing),
    queryFn: async () => {
      if (!head) throw new Error('HUA_PLY_STALE_INPUT')
      const focused = await actions.readScript(id, head.position, reviewing)
      if (focused.activeRun?.id !== run?.id || focused.revision !== view.revision) throw new Error('HUA_PLY_STALE_INPUT')
      const before = focused.suggestions?.length ? (await actions.readDraft(head.documentId, head.version)).content : ''
      return { focused, before }
    },
  })
  const focused = detail.data?.focused
  const stopped = !run && focused?.stoppedRun
  const edited = current && place.read().candidateDrafts?.[id]?.runId === current.id
  const execute = useHandler(async (operation: () => Promise<void>) => {
    if (submitting.current || disabled) return
    submitting.current = true
    setBusy(true)
    report(undefined)
    try {
      await operation()
    } catch (cause) {
      report(mapPlaybookErrorKey(cause))
    } finally {
      submitting.current = false
      setBusy(false)
      reload()
    }
  })
  async function start(work: ScriptView, ids: readonly CheckpointId[]) {
    const first = work.affectedDrafts?.find(item => item.checkpointId === ids[0])
    if (!first || first.blocked || place.read().drafts[first.documentId]) {
      report('updateBlocked')
      return
    }
    const quote = await actions.estimate({ scriptId: id, expectedRevision: work.revision, ...first.position, syncDrafts: ids })
    await actions.run(quote.step, quote.id, brandString<RequestId>(uuidv7()))
    select(undefined)
  }
  const launch = useHandler(() => { void execute(() => start(view, chosen.map(item => item.checkpointId))) })
  const stop = useHandler(() => { if (current) void execute(async () => { await actions.cancel(current.id) }) })
  const check = useHandler(() => { if (current) void execute(async () => { await actions.reconcile(current.id) }) })
  const retry = useHandler(() => {
    if (head && stopped) void execute(() => start(view, [head.checkpointId]))
  })
  const keep = useHandler((event: React.MouseEvent<HTMLButtonElement>) => {
    const draft = drafts.find(item => item.checkpointId === event.currentTarget.value)
    if (!draft) return
    void execute(async () => {
      const latest = await actions.readScript(id, draft.position)
      const item = latest.affectedDrafts?.find(item => item.checkpointId === draft.checkpointId)
      if (!latest.keepChanges || latest.revision !== view.revision || JSON.stringify(item?.changes) !== JSON.stringify(draft.changes)) {
        report('errorStaleInput')
        return
      }
      await actions.amend({ scriptId: id, expectedRevision: view.revision, ...draft.position, keepChanges: latest.keepChanges },
        { documentId: draft.documentId, version: draft.version })
    })
  })
  const decide = useHandler((decision: DraftDecision) => {
    if (!current || !reviewing || edited) return
    void execute(async () => {
      const result = await actions.decide({ scriptId: id, expectedRevision: view.revision }, current.id, decision)
      const remaining = result.pendingSync
      if (!remaining?.length) { close(); return }
      const queued = new Set(pending?.slice(1))
      if (remaining.every(key => queued.has(key))) await start(result, remaining)
    })
  })
  const saved = useSyncExternalStore(place.subscribe, () => place.read().updateReviews?.[id])
  const count = focused?.suggestions?.length ?? 0
  const choices = saved && saved.runId === current?.id && saved.choices.length === count ? saved.choices : '?'.repeat(count)
  const partial = choices.includes('+') || choices.includes('-')
  const accept = useHandler(() => {
    if (!partial) { decide('adopt'); return }
    const acceptChanges = Array.from(choices).flatMap((choice, i) => choice === '+' ? [i + 1] : [])
    decide(acceptChanges.length ? { acceptChanges } : 'reject')
  })
  const save = useHandler((next: string) => {
    if (current) place.write({ updateReviews: { ...place.read().updateReviews, [id]: { runId: current.id, choices: next } } })
  })
  const reject = useHandler(() => { decide('reject') })
  const retryRead = useHandler(() => { void detail.refetch() })
  const canReview = reviewing && focused?.suggestions !== undefined && !edited
  const status = reviewing ? t('stepReview') : current?.state === 'unknown' ? t('stepUnknown') : current ? t('stepWriting')
    : stopped ? t(stopped.state === 'cancelled' ? 'updateStopped' : stopped.reason ?? 'writeFailed') : t('updateWaiting')
  return <Dialog title={t('updateDrafts')} t={t} onClose={close} busy={busy} size={reviewing ? 'lg' : 'md'}
    testId="draft-updates" description={pending && formatMessage(t('updateProgress'), { count: pending.length })}
    footer={<>
      {!run && <Button variant="primary" onClick={launch} disabled={locked || !chosen.length || chosen[0]?.blocked || !!(chosen[0] && unsaved[chosen[0].documentId])}>
        {t('updateSelected')}
      </Button>}
      {current?.state === 'running' && <Button onClick={stop} disabled={locked}>{t('writingCancel')}</Button>}
      {current?.state === 'unknown' && <Button onClick={check} disabled={locked}>{t('writingReconcile')}</Button>}
      {canReview && <>
        <Button variant="ghost" onClick={reject} disabled={locked}>{t('discardCandidate')}</Button>
        <Button variant="primary" onClick={accept} disabled={locked || !focused.actions.includes('adopt') || (partial && choices.includes('?'))}>
          {t(partial ? 'updateCheck' : 'acceptAll')}
        </Button>
      </>}
    </>}>
    <div className={styles.updateList}>
      {drafts.map(draft => {
        const key = draft.checkpointId
        const checked = selected.has(key)
        const blocked = draft.blocked || !!unsaved[draft.documentId]
        const toggle = () => {
          const next = new Set(selected)
          if (checked) next.delete(key)
          else next.add(key)
          select(next)
        }
        return <div key={key} className={styles.updateRow}>
          <label>
            <input type="checkbox" checked={checked} onChange={toggle} disabled={locked || !!run} />
            <span>
              {draftLabel(draft, view, t)}
              <span className={styles.updateReason}>{draft.changes.map(change => causeLabel(change, t)).join(' · ')}</span>
            </span>
          </label>
          {draft === head ? <span role="status">{status}</span> : pending?.includes(key) && <span>{t('updateWaiting')}</span>}
          {blocked ? <span>{t('updateBlocked')}</span> : !run &&
            <Button variant="ghost" disabled={locked} value={key} onClick={keep}>{t('keepDraft')}</Button>}
          {draft === head && stopped && <Button disabled={locked || blocked} onClick={retry}>
            {t('retry')}
          </Button>}
        </div>
      })}
    </div>
    {detail.isError && <p role="alert">{t('draftError')} <Button onClick={retryRead}>{t('retry')}</Button></p>}
    {error && <p role="alert">{t(error)}</p>}
    {edited && <p role="alert">{t('updateEdited')}</p>}
    {reviewing && detail.isLoading && <p role="status">{t('writingUnavailable')}</p>}
    {canReview && detail.data && <Review key={current.id} choices={choices} save={save} before={detail.data.before}
      changes={focused.suggestions} t={t} documentCopy={documentCopy} disabled={locked || !focused.actions.includes('adopt')} />}
  </Dialog>
}

// 服务按原文偏移编号。逐处取所在行，避免长稿的显示差异合并多处修改后用错序号。
function lines(before: string, change: DraftChange) {
  const { beforeStart: start, beforeText, afterText } = change
  const end = start + beforeText.length
  const from = start ? before.lastIndexOf('\n', start - 1) + 1 : 0
  const newline = before.indexOf('\n', end)
  const to = newline < 0 ? before.length : newline
  return buildVersionDiff(before.slice(from, to), before.slice(from, start) + afterText + before.slice(end, to))
}

function Review({ choices, save, before, changes, documentCopy, t, disabled }: Pick<Props, 't' | 'documentCopy' | 'disabled'> & {
  choices: string, save: (next: string) => void, before: string, changes: readonly DraftChange[]
}) {
  const [index, jump] = useState(() => Math.max(0, choices.indexOf('?')))
  const change = changes[index]
  const diff = useMemo(() => change && lines(before, change), [before, change])
  const choose = useHandler((value: '+' | '-') => {
    const next = choices.slice(0, index) + value + choices.slice(index + 1)
    save(next)
    const first = next.indexOf('?')
    if (first >= 0) jump(first)
  })
  const accept = useHandler(() => { choose('+') })
  const discard = useHandler(() => { choose('-') })
  const previous = useHandler(() => { jump(index - 1) })
  const next = useHandler(() => { jump(index + 1) })
  if (!diff) return <p>{documentCopy('diffNoChanges')}</p>
  return <div className={styles.updateList}>
    <div className={styles.compareBar}>
      <span aria-live="polite">{formatMessage(t('updateCurrent'), { current: index + 1, count: changes.length })}</span>
      <Button variant="ghost" disabled={disabled} aria-pressed={choices[index] === '+'} onClick={accept}>{t('acceptPassage')}</Button>
      <Button variant="ghost" disabled={disabled} aria-pressed={choices[index] === '-'} onClick={discard}>{t('dropPassage')}</Button>
      {changes.length > 1 && <div className={styles.compareNavigation}>
        <Button variant="ghost" disabled={!index} onClick={previous}>{t('previousChange')}</Button>
        <Button variant="ghost" disabled={index + 1 === changes.length} onClick={next}>{t('nextChange')}</Button>
      </div>}
    </div>
    <Comparison key={index} diff={diff} count={diff.segments.filter(segment => segment.type === 'change').length} t={t} documentCopy={documentCopy} />
  </div>
}
