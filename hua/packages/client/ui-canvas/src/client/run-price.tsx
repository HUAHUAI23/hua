/** 选择运行与重跑只合计本次计划内的云端节点。 */
import { CanvasEdits } from './editor-draft.ts'
import { useContext, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { CanvasEdge, CanvasNode } from '@hua/contracts'
import type { ServiceConfirmation } from '../types.ts'
import type { NodeId } from '@hua/ids'
import type { CanvasComposerProps, CanvasTranslate } from './node-registry.ts'
import { missingRunInputs } from '@hua/canvas'
import { videoSourceName } from './continuation.ts'
import { collectDownstreamRunnablePlan, limitDownstreamPlan } from '../continuation.ts'
import css from './surface.module.css'

export function extractErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return error.code
  }
  if (error instanceof Error) {
    const match = /\bHUA_(?:GEN|FLOW|CANVAS|TASK)_[A-Z0-9_]+\b/.exec(error.message)
    if (match) return match[0]
  }
  return undefined
}

type QuoteState = { key: string } & ({ amount: number; expiresAt: number; confirmation?: ServiceConfirmation } | { error: string })

/** 报价只属于本次选择。等待编辑保存后再询价，忽略取消后才到达的响应。 */
export function useNodeQuote(
  { quoteNode, t }: Pick<CanvasComposerProps, 'quoteNode' | 't'>,
  key: string | undefined,
  ids: readonly NodeId[],
  predecessors?: ReadonlyMap<NodeId, readonly NodeId[]>,
) {
  const [result, setResult] = useState<QuoteState>()
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => { setResult(undefined); setAttempt(value => value + 1) }, [])
  useEffect(() => {
    if (!key || !quoteNode) {
      setResult(undefined)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    let expiry: ReturnType<typeof setTimeout> | undefined
    const timer = setTimeout(() => {
      void Promise.all(ids.map(id => quoteNode(id, signal, predecessors?.get(id)))).then(quotes => {
        const amount = quotes.reduce((sum, quote) => sum + quote.amount, 0)
        const expiresAt = Math.min(...quotes.map(quote => quote.expiresAt))
        if (signal.aborted) return
        const remaining = expiresAt - Date.now()
        if (remaining <= 0) {
          setResult({ key, error: 'priceFailed' })
          return
        }
        const confirmation = quotes.length === 1 && quotes[0]?.confirmation
        setResult({ key, amount, expiresAt, ...(confirmation && { confirmation }) })
        expiry = setTimeout(retry, remaining)
      }).catch((error: unknown) => {
        if (!signal.aborted) setResult({ key, error: extractErrorCode(error) ?? 'priceFailed' })
      })
    }, 250)
    return () => {
      controller.abort()
      clearTimeout(timer)
      clearTimeout(expiry)
    }
  }, [key, attempt, ids, predecessors, quoteNode, retry])
  const active = result?.key === key ? result : undefined
  const quote = active && 'amount' in active && active.expiresAt > Date.now() ? active : undefined
  const failed = active && 'error' in active
  return {
    quote, retry,
    error: failed ? t(active.error === 'HUA_PRICING_MISSING' ? 'priceMissing' : 'priceFailed') : undefined,
    label: quote ? t('estimatedCost', { amount: quote.amount.toLocaleString() }) : key && !failed ? t('fetchingPrice') : undefined,
  }
}

export function downstreamNodes(id: NodeId, nodes: readonly CanvasNode[], edges: readonly CanvasEdge[], until?: NodeId) {
  const plan = collectDownstreamRunnablePlan(id, nodes, edges)
  const ids = new Set((until ? limitDownstreamPlan(plan, until) : plan).order)
  return nodes.filter(node => ids.has(node.id))
}

export type RunPricing = Pick<CanvasComposerProps, 'billing' | 'quoteNode'>

const noSubscription = () => () => {}
const noSnapshot = () => undefined

/** 以最早过期的报价为准。来源、账号或生成参数改变时立即作废合计。 */
export function useRunPrice(
  { billing, quoteNode }: RunPricing, nodes: readonly CanvasNode[], t: CanvasTranslate,
  edges?: readonly CanvasEdge[], groups?: ReadonlyMap<NodeId, NodeId>,
) {
  const view = useSyncExternalStore(billing?.subscribe ?? noSubscription, billing?.get ?? noSnapshot)
  const edits = useContext(CanvasEdits)
  const subscribe = useCallback((listener: () => void) => {
    if (!edits) return noSubscription()
    const stops = nodes.map(node => edits.subscribe(node.id, listener))
    return () => { for (const stop of stops) stop() }
  }, [edits, nodes])
  const conflict = useSyncExternalStore(subscribe, () => nodes.some(node => edits?.conflict(node.id)))
  const sources = view?.sources
  const plan = useMemo(() => {
    const members = new Set(nodes.map(node => node.id))
    const predecessors = new Map<NodeId, NodeId[]>()
    for (const { source, target, kind } of edges ?? []) {
      if (kind === 'reference' || !members.has(source) || !members.has(target)) continue
      // Multiple independently submitted targets never wait for one another.
      if (groups && (!groups.has(source) || groups.get(source) !== groups.get(target))) continue
      const sourcesForTarget = predecessors.get(target) ?? []
      if (!sourcesForTarget.includes(source)) sourcesForTarget.push(source)
      predecessors.set(target, sourcesForTarget)
    }
    const ids: NodeId[] = []
    const inputs = []
    let pending = false
    for (const { id, data } of nodes) {
      if (!('mediaView' in data)) continue
      const kind = data.nodeType === 'image_generation' ? 'image' : 'video'
      const source = sources?.[kind]
      if (!source) pending = true
      if (source !== 'cloud') continue
      ids.push(id)
      inputs.push([id, data.model, data.prompt, data.params, data.mediaSlots, predecessors.get(id)])
    }
    return { ids, inputs, pending, predecessors }
  }, [nodes, sources, edges, groups])
  const cloud = plan.ids.length > 0
  let reason: string | undefined
  if (view && nodes.length) {
    if (view.failed) reason = t('sourceFailed')
    else if (plan.pending) reason = t('fetchingPrice')
    else if (cloud) reason = view.cloud.blocked ?? (quoteNode ? undefined : t('priceFailed'))
  }
  const key = cloud && !reason && !conflict ? JSON.stringify([plan.inputs, view?.cloud.revision]) : undefined
  const price = useNodeQuote({ quoteNode, t }, key, plan.ids, plan.predecessors)
  function ready() {
    if (conflict || reason || (cloud && (!price.quote || price.quote.expiresAt <= Date.now()))) return false
    const latest = billing?.get()
    return !latest?.failed && latest?.sources === sources
      && (!cloud || (!latest?.cloud.blocked && latest?.cloud.revision === view?.cloud.revision))
  }
  return { ...price, label: reason ?? price.label, ready }
}

/**
 * 整组运行前列出缺内容的上游，避免部分成员已计费后才失败。
 * @returns 用节点标题拼成的列表。上游都已就绪时为 undefined。
 */
export function missingInputNames(
  nodes: readonly CanvasNode[], edges: readonly CanvasEdge[], memberIds: readonly NodeId[], t: CanvasTranslate,
): string | undefined {
  return missingRunInputs(nodes, edges, memberIds)
    .map(({ id, data }) => data.nodeType === 'video_generation' ? videoSourceName(id, nodes, t) : data.title).join(' · ') || undefined
}

/** 缺上游时先说明缺哪个节点，报价失败时只重试询价，不触发生成。 */
export function RunEstimate({ price, missing, t }: {
  price: ReturnType<typeof useRunPrice>; missing?: string | undefined; t: CanvasTranslate
}) {
  if (missing) return <span className={`${css.estimate} ${css.missingInputs}`} role="status" title={missing} data-missing-inputs>{missing}</span>
  if (!price.error && !price.label) return null
  return <span className={css.estimate} role="status">
    {price.error ?? price.label}
    {price.error && <button type="button" onClick={event => { event.stopPropagation(); price.retry() }}>{t('retryPrice')}</button>}
  </span>
}
