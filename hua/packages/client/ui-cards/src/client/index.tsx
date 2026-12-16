import type { Context } from '@deepseek-ai/cordis'
import type { AgentUndoStatus } from '@hua/canvas/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@hua/canvas-yjs/remote'
import type {} from '@hua/ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { useEffect, useRef, useState } from 'react'
import type { CanvasId, NodeId } from '@hua/ids'
import { en, zh, type CanvasCardsLocaleKey } from './locales.ts'
import { routeCanvasCard, type CanvasCardMeta } from './router.ts'
import css from './cards.module.css'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaCards: CanvasCardsLocaleKey }
}

export const inject = ['slots', 'locale', 'remote', 'remote.canvas']

interface Actions {
  canUndo(canvasId: CanvasId, callId: string): Promise<RemoteResult<AgentUndoStatus>>
  undo(canvasId: CanvasId, callId: string): Promise<RemoteResult<AgentUndoStatus>>
  locate(canvasId: CanvasId, nodeId: NodeId): Promise<boolean>
  subscribe(canvasId: CanvasId, refresh: () => void): () => void
}

type Props = ToolCallViewProps & PropsLocale<'huaCards'> & InjectFace<{ actions: Actions }>
type CardProps = Pick<Props, 't' | 'actions' | 'callId'> & { meta: CanvasCardMeta }

/** Use the owner-supplied generic row for pending calls, errors and unsupported results. */
export function Card(props: Props) {
  if (props.phase !== 'result' || props.block.isError) return props.fallback
  const meta = routeCanvasCard(props.toolName, props.block.meta)
  if (!meta) return props.fallback
  return <CanvasCard key={props.callId} meta={meta} t={props.t} actions={props.actions} callId={props.callId} />
}

function CanvasCard({ meta, t, actions, callId }: CardProps) {
  const [unavailable, setUnavailable] = useState(false)
  const locate = async (id: NodeId) => {
    try {
      setUnavailable(!await actions.locate(meta.canvasId, id))
    } catch {
      setUnavailable(true)
    }
  }
  const button = (id: NodeId) => <button type="button" onClick={() => { void locate(id) }}>{t('locate')}</button>
  const failure = unavailable && <p role="status">{t('unavailable')}</p>
  if (meta.schema === 'hua.canvas.read.v1') return <details className={css.card}>
    <summary>{t('read')} · {t('count').replace('{count}', String(meta.totalNodes))}</summary>
    {meta.nodes.map(node => <div key={node.id}><span>{node.title || node.id}</span>{button(node.id)}</div>)}
    {failure}
  </details>
  const added = meta.schema === 'hua.canvas.nodes-added.v1'
  return <section className={css.card}>
    <header><strong>{t(added ? 'added' : 'updated')}{added && ' · ' + meta.nodes.length}</strong>
      <small title={callId}>{t('agent')}</small></header>
    {added ? meta.nodes.map(node => <div key={node.id}>
      <span>{node.title || t('text')}<small>{t('text')} · {node.summary}</small></span>{button(node.id)}
    </div>) : <div><span>{meta.fields.map(field => t(field)).join(' · ')}</span>{button(meta.nodeId)}</div>}
    {failure}
    <Undo canvasId={meta.canvasId} callId={callId} t={t} actions={actions} />
  </section>
}

const reasons = {
  'unknown-call': 'unknownCall', 'history-cleared': 'historyCleared', superseded: 'superseded',
  'already-undone': 'alreadyUndone', undone: 'alreadyUndone', failed: 'undoFailed',
} as const

function Undo({ canvasId, callId, t, actions }: Omit<CardProps, 'meta'> & { canvasId: CanvasId }) {
  const [state, setState] = useState<AgentUndoStatus | 'loading' | 'failed'>('loading')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const generation = useRef(0)
  useEffect(() => {
    const refresh = () => {
      const current = ++generation.current
      void actions.canUndo(canvasId, callId).then(result => {
        if (generation.current === current) setState(result.ok ? result.value : 'failed')
      }).catch(() => { if (generation.current === current) setState('failed') })
    }
    refresh()
    const unsubscribe = actions.subscribe(canvasId, refresh)
    return () => { generation.current++; unsubscribe() }
  }, [actions, callId, canvasId, retry])
  const undo = async () => {
    if (busy || state !== 'available') return
    setBusy(true)
    try {
      const result = await actions.undo(canvasId, callId)
      setState(result.ok ? result.value : 'failed')
    } catch {
      setState('failed')
    } finally {
      generation.current++
      setBusy(false)
    }
  }
  const label = state === 'loading' ? t('checkingUndo') : t('undo')
  return <footer>
    {state !== 'loading' && state !== 'available' && <small role="status">{t(reasons[state])}</small>}
    {state === 'failed' ? <button type="button" onClick={() => { setRetry(value => value + 1) }}>{t('retry')}</button>
      : <button type="button" disabled={busy || state !== 'available'} onClick={() => { void undo() }}>{busy ? t('undoing') : label}</button>}
  </footer>
}

/** Register the three versioned canvas tool views and listen for confirmed edits. */
export function apply(ctx: Context): void {
  const listeners = new Map<() => void, CanvasId>()
  ctx.on('hua/canvas/changed', id => {
    for (const [refresh, canvasId] of listeners) if (canvasId === id) refresh()
  })
  ctx.on('connection/reset', () => { for (const refresh of listeners.keys()) refresh() })
  const actions: Actions = {
    canUndo: (canvasId, callId) => ctx.remote.canvas.canUndoAgentCall({ canvasId }, callId),
    undo: (canvasId, callId) => ctx.remote.canvas.undoAgentCall({ canvasId }, callId),
    locate: async (canvasId, nodeId) => {
      const result = await ctx.remote.canvas.hasNode({ canvasId }, nodeId)
      if (!result.ok || !result.value) return false
      ctx.emit('hua/canvas/navigate', { canvasId, nodeId })
      return true
    },
    subscribe: (canvasId, refresh) => {
      listeners.set(refresh, canvasId)
      return () => { listeners.delete(refresh) }
    },
  }
  ctx.effect(() => ctx.locale.register('huaCards', { en, zh }), 'hua canvas card dictionaries')
  for (const key of ['canvas_add_nodes', 'canvas_update_node', 'canvas_read']) {
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
      name: 'tool.call.toolview', key, locale: 'huaCards',
      inject: () => ({ actions }),
    }, Card))
  }
}
