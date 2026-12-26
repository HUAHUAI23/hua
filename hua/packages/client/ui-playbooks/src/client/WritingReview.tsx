/** 写作前显示当前步骤的材料与目标，链订阅只读，不派发生成。 */
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ChainSnapshot } from '@hua/chains/types'
import type { BasisRef } from '@hua/documents/types'
import { uuidv7 } from '@hua/ids'
import type { Position, Quote, RequestId, RunView, ScriptView } from '@hua/playbooks/types'
import { locationLabel } from './BasisPath.tsx'
import { extractUnpricedModel, mapPlaybookErrorKey } from './domain.ts'
import { formatMessage, writingTokens, type TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import styles from './playbooks.module.css'

interface Props {
  actions: PlaybooksActions
  sessionId: SessionId | undefined
  view: ScriptView
  disabled: boolean
  navigate: (position: Position | null) => void
  reload: () => void
  t: TranslateFn
}

function cost(value: Quote['ceiling']) {
  return `${value.amount} ${value.currency}`
}

function writingScope({ materials, target, checkpoint }: Quote) {
  return { materials, target, checkpoint }
}

/**
 * @param props - 当前步骤及画布主会话。
 * @returns 输入范围、运行进度、候选审阅和版本交接操作。
 */
export function WritingReview({ actions, sessionId, view, disabled, navigate, reload, t }: Props) {
  const { focus, activeRun: run, revision, id } = view
  const saved = view.checkpoints.at(-1)
  const [receipt, setReceipt] = useState<BasisRef>()
  const [result, setResult] = useState<RunView>()
  const [busy, setBusy] = useState(false)
  const [scopeChanged, setScopeChanged] = useState(false)
  const [error, setError] = useState<string>()
  const [submitUnpriced, setUnpriced] = useState<string>()
  const [snapshot, setSnapshot] = useState<ChainSnapshot>()
  const [disconnected, setDisconnected] = useState(false)
  const [attempt, retry] = useState(0)
  // PLY 可能先移除活动运行，保留原链订阅直到 CHN 送达终态。
  useEffect(() => {
    if (run) setResult(run)
  }, [run])
  const last = result?.scriptId === id ? result : undefined
  const tracked = run ?? last
  const chainId = tracked?.chainRunId
  const reviewing = run?.position.stageId === focus.stageId && run.position.stepId === focus.stepId
    && run.position.episode === focus.episode && run.state === 'awaiting_checkpoint'
  const adopted = useQuery({
    queryKey: ['hua', 'playbooks', 'version', saved?.documentId, saved?.version],
    enabled: reviewing && !!saved,
    queryFn: () => saved ? actions.readDraft(saved.documentId, saved.version) : null,
  })
  const allowed = (action: ScriptView['actions'][number]) => view.actions.includes(action)
  const writable = !run && allowed('estimate') && (!actions.retainSession || sessionId !== undefined)
  const queryClient = useQueryClient()
  const queryKey = ['hua', 'playbooks', 'writing', sessionId, id, revision, focus]
  const step = { scriptId: id, expectedRevision: revision, ...focus }
  const preview = useQuery({
    queryKey,
    enabled: writable,
    queryFn: async () => writingScope(await actions.estimate(step)),
  })
  const { refetch } = preview
  useEffect(() => {
    if (writable) return actions.onDocumentUpdate?.(() => { void refetch() })
  }, [actions, writable, refetch])
  const scope = writable && !preview.isFetching && !preview.isError ? preview.data : undefined
  const previewUnpriced = writable && preview.isError ? extractUnpricedModel(preview.error) : undefined
  const unpriced = previewUnpriced ?? submitUnpriced
  const locked = disabled || busy || Boolean(error)
  const batch = view.stages.find(stage => stage.stageId === focus.stageId)?.batch

  useEffect(() => {
    setSnapshot(undefined)
    setDisconnected(false)
    if (!chainId || !sessionId) return
    const controller = new AbortController()
    const { signal } = controller
    const watch = async () => {
      for await (const item of actions.watchChain(sessionId, chainId, signal)) {
        if (signal.aborted) return
        setSnapshot(item)
        if (item.outcome) return
      }
      if (!signal.aborted) setDisconnected(true)
    }
    void watch().catch(() => { if (!signal.aborted) setDisconnected(true) })
    return () => { controller.abort() }
  }, [actions, chainId, sessionId, attempt, reviewing])

  const chain = chainId && snapshot?.run.id === chainId ? snapshot : undefined
  const outcome = chain?.run.application === 'playbook' && chain.outcome?.runId === chainId
    ? chain.outcome : undefined
  const failure = (outcome?.status === 'failed' || outcome?.status === 'interrupted')
    && chain?.run.status === outcome.status ? outcome : undefined
  const terminal = last && ['cancelled', 'failed', 'interrupted', 'adopted', 'rejected'].includes(last.state)
    ? last : undefined
  const candidate = reviewing && chain?.run.status === 'succeeded' && outcome?.status === 'succeeded'
    && outcome.candidate.chain === 'screenplay' && !outcome.receipts.length
    ? outcome.candidate.content : undefined
  const usage = failure?.usage ?? tracked?.usage ?? outcome?.usage
  const edit = { scriptId: id, expectedRevision: revision }
  async function submit(operation: () => Promise<void>) {
    setBusy(true)
    setReceipt(undefined)
    setResult(undefined)
    setUnpriced(undefined)
    try {
      await operation()
    } catch (cause) {
      const model = extractUnpricedModel(cause)
      if (model === undefined) setError(t(mapPlaybookErrorKey(cause)))
      else setUnpriced(model)
    } finally {
      setBusy(false)
    }
  }
  function update(request: () => Promise<RunView>) {
    void submit(async () => {
      const next = await request()
      setResult(next)
      reload()
    })
  }
  function startWriting() {
    if (!scope) return
    void submit(async () => {
      setScopeChanged(false)
      const latest = await actions.estimate(step)
      const current = writingScope(latest)
      if (JSON.stringify(current) !== JSON.stringify(scope)) {
        queryClient.setQueryData(queryKey, current)
        setScopeChanged(true)
        return
      }
      setResult(await actions.run(latest.step, latest.id, brandString<RequestId>(uuidv7())))
      reload()
    })
  }
  function decide(choice: 'adopt' | 'reject') {
    if (!run) return
    void submit(async () => {
      await actions.decide(edit, run.id, choice)
      reload()
    })
  }
  const handoff = allowed('handoff') && !view.changes.length && !view.waiting.length
  return <>
    {error && <div role="alert">{error} <button type="button" className={styles.secondaryButton}
      onClick={() => { setError(undefined); reload() }}>{t('detailReload')}</button></div>}
    {unpriced && <div role="alert">
      {formatMessage(t('writingPriceMissing'), { model: unpriced.slice(unpriced.indexOf('/') + 1) })}
      {' '}<button type="button" className={styles.secondaryButton}
        onClick={() => { actions.openModelPrice(unpriced) }}>{t('writingPriceSettings')}</button>
      {previewUnpriced && <button type="button" className={styles.secondaryButton}
        onClick={() => { void refetch() }}>{t('detailReload')}</button>}
    </div>}
    {batch && <span className={styles.stateDesc}>{formatMessage(t('writingBatch'), { from: batch.from, to: batch.to })}</span>}
    {failure && <p role="status">{t(failure.status)} · {failure.errorCode}</p>}
    {run && !failure && <div role="status" className={styles.detailStatusBanner}>
      {locationLabel(view, run.position, t)} · {t(run.state)}
      {chain && ` · ${chain.run.progress.completed}/${chain.run.progress.total}`}
      {run.chainErrorCode && ` · ${run.chainErrorCode}`}
    </div>}
    {!run && !failure && terminal && <p role="status">{t(terminal.state)} {terminal.chainErrorCode}</p>}
    {usage && <span>{usage.metrics.unpriced
      ? writingTokens(usage.metrics, t)
      : `${t('writingUsage')} · ${cost(usage)}`}</span>}
    {run && (run.position.stageId !== focus.stageId || run.position.stepId !== focus.stepId || run.position.episode !== focus.episode)
      ? <button type="button" className={styles.detailStepButton} onClick={() => { navigate(run.position) }}>{t('writingLocate')}</button>
      : <>
        {disconnected && <div role="alert">{t('writingDisconnected')} <button className={styles.secondaryButton}
          type="button" onClick={() => { retry(attempt + 1) }}>{t('detailReload')}</button></div>}
        {reviewing && <div className={styles.manuscripts}>
          {saved && <article><strong>{formatMessage(t('adoptedDraft'), { version: saved.version })}</strong>
            {adopted.isError ? <button type="button" className={styles.secondaryButton} onClick={() => { void adopted.refetch() }}>{t('detailReload')}</button>
              : <pre>{adopted.data?.content ?? t('detailLoading')}</pre>}
          </article>}
          <article><strong>{t('writingCandidate')}</strong>
            {candidate ? <pre>{candidate}</pre> : <p role="status">{t('writingUnavailable')}</p>}
          </article>
        </div>}
        {writable && preview.isFetching && <span role="status">{t('detailLoading')}</span>}
        {writable && preview.isError && !previewUnpriced && <div role="alert">{t(mapPlaybookErrorKey(preview.error))}
          <button type="button" className={styles.secondaryButton} onClick={() => { void refetch() }}>{t('detailReload')}</button>
        </div>}
        {scope && <div className={styles.writingOffer}>
          {scopeChanged && <span role="status">{t('writingScopeChanged')}</span>}
          <strong>{t('writingInputs')} · {view.method.language}</strong>
          <span>{t(scope.checkpoint === 'auto_if_ready' ? 'writingAuto' : 'writingManual')}</span>
          {scope.materials.map(material => <button type="button" key={material.documentId} className={styles.detailStepButton}
            onClick={() => { navigate(material.position) }}>{locationLabel(view, material.position, t)} · v{material.version}</button>)}
          <span>{t('writingTarget')} · {scope.target.kind === 'create' ? scope.target.title
            : `${scope.target.documentId} · v${scope.target.expectedVersion}`}</span>
        </div>}
        <div className={styles.detailHeaderControls} aria-busy={busy}>
          {scope && <button type="button" className={styles.primaryButton} disabled={locked}
            onClick={startWriting}>{t('writingStart')}</button>}
          {run && allowed('cancel') && <button type="button" className={styles.secondaryButton} disabled={locked}
            onClick={() => { update(() => actions.cancel(run.id)) }}>{t('writingCancel')}</button>}
          {run && allowed('reconcile') && <button type="button" className={styles.secondaryButton} disabled={locked}
            onClick={() => { update(() => actions.reconcile(run.id)) }}>{t('writingReconcile')}</button>}
          {reviewing && <>
            <button type="button" className={styles.secondaryButton} disabled={locked || !allowed('reject')}
              onClick={() => { decide('reject') }}>{t('writingReject')}</button>
            <button type="button" className={styles.primaryButton} disabled={locked || !allowed('adopt') || !candidate || !!view.changes.length}
              onClick={() => { decide('adopt') }}>{t('writingAdopt')}</button>
          </>}
        </div>
      </>}
    {saved && focus.stepId === view.method.delivery.stepId && <div className={styles.detailHeaderControls}>
      <button className={styles.secondaryButton} type="button" disabled={locked || !handoff}
        onClick={() => { void submit(async () => {
          const ref = await actions.handoff(id, focus.episode)
          if (ref.documentId !== saved.documentId || ref.version !== saved.version) {
            setError(t('errorRevisionConflict'))
            return
          }
          setReceipt(ref)
        }) }}>{t('writingHandoff')}</button>
      {!handoff ? <span>{t('errorStaleInput')}</span> : receipt?.documentId === saved.documentId && receipt.version === saved.version
        && <output className={styles.writingOffer}>{receipt.documentId} · v{receipt.version}</output>}
    </div>}
  </>
}
