import { useAssetNames, type NameActions } from './asset-names.ts'
/** Keep recorded summaries separate from explicitly requested, session-scoped snapshots. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { isWritingSession } from '@hua/documents/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ChainRunId, ChainSnapshot, Selection } from '@hua/chains/types'
import { shotGuidance, shotLabel, shotReport } from '@hua/ui-kit/client'
import { isPlanItemBlocked, shotTiming } from '@hua/contracts'
import { useEffect, useState } from 'react'
import { ASSET_TYPE_KEYS, type AssetCardActions } from './asset-changed-card.tsx'
import type { PromptAbility, PromptFocus } from '@hua/ui-settings-models/client'
import type { ChainMeta } from './chain.ts'
import type { DocumentCardActions } from './document-changed-card.tsx'
import type { FlowRunCardActions } from './flow-run-card.tsx'
import css from './cards.module.css'

/** Session-bound operations available after opening the current result. */
export interface ChainActions extends NameActions {
  openPrompt(ability: PromptAbility, locale: PromptFocus['locale']): void
  watchChain(session: SessionId, id: ChainRunId, signal: AbortSignal): AsyncIterable<ChainSnapshot>
  cancelChain(session: SessionId, id: ChainRunId): Promise<void>
  adjustDurations(session: SessionId, id: ChainRunId): Promise<ChainSnapshot>
  applyChain(session: SessionId, id: ChainRunId, selection: Selection): Promise<void>
}

interface Props {
  meta: ChainMeta
  locale: PromptFocus['locale']
  session: SessionId
  t: PropsLocale<'huaCards'>['t']
  actions: ChainActions & Pick<DocumentCardActions, 'openDocument' | 'onReset'>
    & Pick<AssetCardActions, 'locateAsset'> & Pick<FlowRunCardActions, 'locate'>
}

const abilityLabels = {
  screenplay: 'writeScript', storyboard: 'writeStoryboard', style: 'setStyle', assets_extract: 'extractAssets',
  shots_compile: 'compileShots', review: 'reviewShots', watch: 'watchVideo',
} as const satisfies Record<PromptAbility, string>

const status = {
  running: 'statusRunning', succeeded: 'statusSucceeded', cancelled: 'statusCancelled',
  interrupted: 'ply_interrupted', unknown: 'ply_unknown', failed: 'ply_failed',
} as const

/** @param props - Recorded metadata and session actions.
 * @returns Historical result with an independent live review on request.
 */
export function ChainCard({ meta, locale, session, actions, t }: Props) {
  if (meta.schema === 'hua.chain.catalog.v1') return <section className={css.card}>
    {meta.chains.map(c => <p key={c.key}>{t(abilityLabels[c.key])} · {c.inputs.join(', ')} {c.available ? '' : c.reason ?? t('plyMissing')}</p>)}
  </section>
  const estimate = 'estimate' in meta && meta.estimate
  const usage = 'usage' in meta && meta.usage
  return <section className={css.card} data-card-kind="chain">
    <header><strong>{t(abilityLabels[meta.chain])}</strong>{'status' in meta ? t(status[meta.status]) : t('chainApplied')}</header>
    {'progress' in meta && <small>{meta.status === 'running' && meta.stage !== 'running' && t(meta.stage === 'repair' ? 'chainRepair' : 'statusQueued') + ' · '}{meta.progress.completed}/{meta.progress.total}</small>}
    {estimate && <small>{t('estimateLabel', { amount: `${estimate.amount} ${estimate.currency}` })}</small>}
    {usage && <small>{t('plyUsed', { amount: `${usage.amount} ${usage.currency}` })}</small>}
    {'application' in meta && meta.application !== 'direct' && <p>{t(meta.application === 'playbook' ? 'chainPly' : 'chainReport')}</p>}
    {meta.schema === 'hua.chain.run.v1' && meta.watchSegments?.map((s, i) => <small key={i}>{s.fromMs}–{s.toMs} ms</small>)}
    {meta.schema === 'hua.chain.apply.v1' && <>
      {meta.receipt.kind === 'plan' && <p>{t('shotInserted')}</p>}
      {meta.receipt.kind === 'document' && <p>v{meta.receipt.version}</p>}
      {meta.receipt.kind === 'style' && <p>v{meta.receipt.rev}</p>}
      {meta.receipt.kind === 'asset' && <p>{t('assetSaved')}</p>}
    </>}
    <div className={css.playbookActions}>
      <button type="button" onClick={() => { actions.openPrompt(meta.chain, locale) }}>{t('editPrompts')}</button>
    </div>
    <Review key={session + meta.runId} meta={meta} session={session} t={t} actions={actions} />
  </section>
}

function Review({ meta, session, actions, t }: Omit<Props, 'locale'> & { meta: Exclude<ChainMeta, { chains: object }> }) {
  const [attempt, retry] = useState(0)
  const [snapshot, update] = useState<ChainSnapshot>()
  const names = useAssetNames(actions, snapshot?.run.scope)
  const [unavailable, setUnavailable] = useState(false)
  const [failed, fail] = useState(false)
  const [stale, setStale] = useState(false)
  const [busy, lock] = useState(false)
  const [position, select] = useState('')
  const [submitted, mark] = useState<number>()
  const id = meta.runId
  useEffect(() => {
    if (!attempt) return
    const controller = new AbortController()
    const { signal } = controller
    const dispose = actions.onReset(() => { update(undefined); retry(n => n + 1) })
    const watch = async () => {
      for await (const next of actions.watchChain(session, id, signal)) {
        if (signal.aborted) return
        if (next.run.id !== id || next.run.chain !== meta.chain || (next.outcome && next.outcome.runId !== id)) break
        update(prev => prev && prev.run.seq >= next.run.seq ? prev : next)
      }
      if (!signal.aborted) fail(true)
    }
    void watch().catch(() => { if (!signal.aborted) fail(true) })
    return () => { controller.abort(); dispose() }
  }, [attempt, session, actions, id, meta.chain])
  if (failed || !attempt) return <>
    {meta.schema === 'hua.chain.read.v1' && <>
      <small>{t('chainIssues')} {meta.diagnosticCount} · {t('chainReceipts')} {meta.receiptCount}</small>
      {meta.errorCode && <p>{t(meta.chain === 'shots_compile' ? shotGuidance(meta.errorCode) : 'chainError')}</p>}
      {meta.blockedShotIds.length > 0 && <p>{t('shotReview')}</p>}
    </>}
    <footer className={css.playbookActions}>
      {failed && <p role="alert">{t('chainError')}</p>}
      <button type="button" onClick={() => { update(undefined); mark(undefined); fail(false); retry(n => n + 1) }}>{t(failed ? 'retry' : 'chainLive')}</button>
    </footer>
  </>
  if (!snapshot) return <p role="status">{t('chainLoading')}</p>
  const { run, outcome } = snapshot
  const candidate = run.status === 'succeeded' && outcome?.status === 'succeeded' ? outcome.candidate : undefined
  const direct = run.application === 'direct' && 'application' in meta && meta.application === 'direct'
    && candidate?.chain === meta.chain && candidate.chain !== 'review' && candidate.chain !== 'watch'
  const perform = async (task: () => Promise<boolean | void>) => {
    lock(true)
    try {
      if (await task() === false) fail(true)
    } catch (error) {
      if (error instanceof Error && ['HUA_CHAIN_STALE_INPUT', 'HUA_CANVAS_FINGERPRINT_CONFLICT'].includes(error.message)) setStale(true)
      else fail(true)
    } finally {
      lock(false)
    }
  }
  const openDocument = async (id: Parameters<DocumentCardActions['openDocument']>[0], version?: number) => {
    const canvasId = run.targetCanvasId ?? (run.scope.kind === 'canvas' ? run.scope.id : undefined)
    setUnavailable(!await actions.openDocument(id, version, { sessionId: session, ...(canvasId && { canvasId }) }))
  }
  const plan = candidate?.chain === 'shots_compile'
  const adjust = async () => {
    const next = await actions.adjustDurations(session, id)
    if (next.run.id !== id || next.outcome?.runId !== id || next.run.chain !== 'shots_compile') return false
    update(prev => prev && prev.run.seq >= next.run.seq ? prev : next)
  }
  const blocked = plan && candidate.graph.items.some(isPlanItemBlocked)
  const pending = stale || busy || submitted === run.seq
  const items = plan ? candidate.graph.items : []
  const shotName = (id: string, fallback: number) => {
    const index = items.findIndex(item => item.identity.shotId === id)
    return shotLabel(t, (index < 0 ? fallback : index) + 1, items[index])
  }
  const submit = (task: () => Promise<void>) => {
    mark(run.seq)
    void perform(task)
  }
  const locations = candidate?.chain === 'review' ? candidate.shots.map((_, i) => shotLabel(t, i + 1))
    : candidate?.chain === 'watch' ? candidate.observations.map(s => `${s.fromMs}–${s.toMs} ms`) : []
  const style = candidate?.chain === 'style' ? candidate : undefined
  const receipts = outcome?.receipts ?? []
  return <article>
    {unavailable && <p role="alert">{t(isWritingSession(session) ? 'writingUnavailable' : 'documentUnavailable')}</p>}
    <strong>{t(status[run.status])} · {run.progress.completed}/{run.progress.total}</strong>
    {run.status === 'running' && <>
      {run.stage === 'repair' && t('chainRepair')}
      {run.application !== 'playbook' && <button type="button" disabled={pending}
        onClick={() => { submit(() => actions.cancelChain(session, id)) }}>{t('cancelTask')}</button>}
    </>}
    {outcome && outcome.usage.currency !== 'unknown' && <small>{t('plyUsed', { amount: `${outcome.usage.amount} ${outcome.usage.currency}` })}</small>}
    {outcome && 'errorCode' in outcome && <p role="alert">{t(meta.chain === 'shots_compile' ? shotGuidance(outcome.errorCode) : 'chainError')}</p>}
    {outcome?.diagnostics.map((d, i) => <p key={i}>{d.shotId && items.some(item => item.identity.shotId === d.shotId) && shotName(d.shotId, i) + ' · '}{meta.chain === 'shots_compile' ? t(shotGuidance(d.code)) : d.message}</p>)}
    {candidate && 'content' in candidate && <>
      {candidate.basisRefs.map(ref => <button type="button" key={ref.documentId} disabled={busy}
        onClick={() => { void perform(() => openDocument(ref.documentId, ref.version)) }}>{t('openInEditor')} v{ref.version}</button>)}
      <p className={css.chainText}>{candidate.chain === 'storyboard' ? names.display(candidate.content) : candidate.content}</p>
    </>}
    {candidate?.chain === 'storyboard' && candidate.shots.map((shot, i) =>
      <small key={shot.shotId}>{shotLabel(t, i + 1)} · {shot.durationSeconds} s · {names.display(shot.body)}</small>)}
    {style && <article>
      <strong>{style.unchanged ? t('chainSame') : t(run.styleBaseRev ? 'chainUpdate' : 'chainCreate')}
        {run.styleBaseRev && <> · v{run.styleBaseRev}</>}</strong>
      <p className={css.chainText}>{style.profile.summary}</p>
      <Field label={t('chainImage')} value={style.profile.image.prompt} />
      <Field label={t('chainNegativeImage')} value={style.profile.image.negativePrompt || t('chainEmpty')} />
      <Field label={t('chainVideo')} value={style.profile.video.prompt} />
      <Field label={t('chainNegativeVideo')} value={style.profile.video.negativePrompt || t('chainEmpty')} />
      <Field label={t('chainNotes')} value={style.profile.referenceNotes?.join('\n') || t('chainEmpty')} />
      {style.profile.sourceText && <Field label={t('chainSource')} value={style.profile.sourceText} />}
    </article>}
    {locations.length > 1 && <label>{t('locate')} <select value={position} onChange={event => { select(event.target.value) }}>
      <option value="">{t('chainAll')}</option>
      {locations.map((location, i) => <option key={i} value={i}>{location}</option>)}
    </select></label>}
    {candidate?.chain === 'review' && candidate.shots.map((s, i) => (!position || Number(position) === i) &&
      <article key={s.shotId}>
        <p>{shotLabel(t, i + 1)} · {s.evidence}</p>
        {s.deviations.length > 0 && <Field label={t('chainDeviations')} value={s.deviations.join('\n')} />}
        {s.suggestions.length > 0 && <Field label={t('chainSuggestions')} value={s.suggestions.join('\n')} />}
        {s.unknowns.length > 0 && <Field label={t('chainUnknowns')} value={s.unknowns.join('\n')} />}
      </article>)}
    {candidate?.chain === 'watch' && candidate.observations.map((s, i) => (!position || Number(position) === i) &&
      <article key={i}>
        <p>{s.fromMs}–{s.toMs} ms · {s.observation}</p>
        {s.matches.length > 0 && <Field label={t('chainMatches')} value={s.matches.join('\n')} />}
        {s.differences.length > 0 && <Field label={t('chainDifferences')} value={s.differences.join('\n')} />}
        {s.unknowns.length > 0 && <Field label={t('chainUnknowns')} value={s.unknowns.join('\n')} />}
      </article>)}
    {candidate?.chain === 'assets_extract' && candidate.items.map(item => <article key={item.itemId}>
      <strong>{t(item.input.createOnly ? 'chainCreate' : 'chainUpdate')} · {t(ASSET_TYPE_KEYS[item.input.type])} · {item.input.name}</strong>
      {item.input.description !== undefined && <Field label={t('chainDescription')} value={item.input.description || t('chainEmpty')} />}
      {item.input.variants?.map(v => <section key={v.stateKey}>
        <Field label={t('chainVariant')} value={`${v.stateKey} · ${v.title}`} />
        {v.inheritsFromVariantId && <Field label={t('chainParent')} value={v.inheritsFromVariantId} />}
      </section>)}
      <Field label={t('chainEvidence')} value={item.evidence} />
      {direct && <button type="button" disabled={pending || receipts.some(r => r.kind === 'asset' && r.itemId === item.itemId)}
        onClick={() => { submit(() => actions.applyChain(session, id, { kind: 'asset', itemId: item.itemId })) }}>{t('chainApply')}</button>}
    </article>)}
    {items.map((item, i) => {
      const { identity, report } = item
      const timing = shotTiming(report)
      const display = shotReport(t, report)
      return <article key={identity.shotId}>
        <button type="button" disabled={busy} onClick={() => { void perform(() => openDocument(identity.documentId)) }}>{shotLabel(t, i + 1, item)}</button>
        {display.mode && ' · ' + display.mode}
        {!receipts.length && display.status && ' · ' + display.status}
        {timing && <small>{t('shotTiming', { requested: timing.requested, options: display.options })}
          {timing.needsAdjustment && ' · ' + t('nearestTiming', { seconds: timing.seconds })}</small>}
        {report.blockedRefs.map(ref => <p key={ref.refKey}>{t(shotGuidance(ref.reason))} <button type="button" disabled={busy}
          onClick={() => { void perform(() => actions.locateAsset({ scope: run.scope, ref: ref.refKey })) }}>{names.labels.get(ref.refKey) ?? t('openAssetBoard')}</button></p>)}
        {display.notes.map(message => <small key={message}>{message}</small>)}
      </article>
    })}
    {stale && <p role="alert">{t('shotStale')}</p>}
    {receipts.map((r, i) => r.kind === 'document' ? <button type="button" key={i} disabled={busy}
      onClick={() => { void perform(() => openDocument(r.documentId, r.version)) }}>{t('openInEditor')} v{r.version}</button>
      : r.kind === 'asset' ? <button type="button" key={i} disabled={busy}
        onClick={() => { void perform(() => actions.locateAsset({ scope: run.scope, ref: r.refKey, assetId: r.assetId })) }}>{names.labels.get(r.refKey) ?? t('openAssetBoard')}</button>
        : r.kind === 'plan' ? r.result.items.map((item, index) => item.nodes.map(node => <button type="button" key={node.nodeId} disabled={busy}
            onClick={() => { void perform(() => actions.locate(r.result.canvasId, node.nodeId)) }}>{t('locate')} {shotName(item.identity.shotId, index)}
              {'skipReason' in node && node.skipReason === 'prompt_edited' && ' · ' + t('shotPreserved')}</button>))
          : <small key={i}>{t('setStyle')} v{r.rev}</small>)}
    {direct && candidate.chain !== 'assets_extract' && <footer className={plan ? css.playbookActions : undefined}>
      {plan && !receipts.length && candidate.graph.items.some(({ report }) => shotTiming(report)?.needsAdjustment) &&
        <button type="button" disabled={pending} onClick={() => { void perform(adjust) }}>
          {t(busy ? 'adjustingDurations' : 'adjustDurations')}
        </button>}
      <button type="button" disabled={pending || receipts.length > 0 || blocked}
        onClick={() => { submit(() => actions.applyChain(session, id, { kind: 'all' })) }}>
        {t(receipts.length ? 'chainApplied' : plan ? 'chainInsert' : 'chainApply')}
      </button>
    </footer>}
  </article>
}

function Field({ label, value }: { label: string; value: string }) {
  return <p className={css.chainText}><strong>{label}</strong> · {value}</p>
}
