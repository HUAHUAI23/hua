import type { Context } from '@deepseek-ai/cordis'
import type { AgentUndoStatus } from '@hua/canvas/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@hua/canvas-yjs/remote'
import type {} from '@hua/ui-layout/client'
import cardTasksRemote from '@hua/ui-cards/remote'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { useEffect, useRef, useState } from 'react'
import type { CanvasId, NodeId } from '@hua/ids'
import type { CardTaskRetryTarget, CardTaskSnapshot, CardTaskTarget } from '../types.ts'
import { en, zh, type CanvasCardsLocaleKey } from './locales.ts'
import { routeCanvasCard, type CanvasCardMeta } from './router.ts'
import { GenerateImageCard, type TaskCardActions } from './generate-image-card.tsx'
import { TaskProjectionStore } from './task-projection.ts'
import css from './cards.module.css'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaCards: CanvasCardsLocaleKey }
}

export const inject = ['slots', 'locale', 'remote', 'remote.canvas']

interface Actions extends TaskCardActions {
  canUndo(canvasId: CanvasId, callId: string): Promise<RemoteResult<AgentUndoStatus>>
  undo(canvasId: CanvasId, callId: string): Promise<RemoteResult<AgentUndoStatus>>
  subscribe(canvasId: CanvasId, refresh: () => void): () => void
}

type Props = ToolCallViewProps & PropsLocale<'huaCards'> & InjectFace<{ actions: Actions }>
type CanvasOnlyMeta = Exclude<CanvasCardMeta, { schema: 'hua.generate-image.v1' }>
type CardProps = Pick<Props, 't' | 'actions' | 'callId'> & { meta: CanvasOnlyMeta; title: string }

/**
 * Use the owner-supplied generic row for pending calls, errors and unsupported results.
 * @param props - tool call view props, locale binding, and injected Host actions.
 * @returns Versioned tool card or the generic Harness fallback row.
 */
export function Card(props: Props) {
  if (props.phase !== 'result' || props.block.isError) return props.fallback
  const meta = routeCanvasCard(props.toolName, props.block.meta)
  if (!meta) return props.fallback
  if (meta.schema === 'hua.generate-image.v1') {
    return <GenerateImageCard key={props.callId} meta={meta} callId={props.callId} t={props.t} actions={props.actions} />
  }
  let title = ''
  if (meta.schema === 'hua.canvas.node-updated.v1' && meta.fields.includes('title')) {
    const patch = props.block.args.value('patch')
    if (patch && typeof patch === 'object' && !Array.isArray(patch) && typeof patch.title === 'string') {
      title = patch.title.trim()
    }
  }
  return <CanvasCard key={props.callId} title={title} meta={meta} t={props.t} actions={props.actions} callId={props.callId} />
}

function CanvasCard({ meta, title, t, actions, callId }: CardProps) {
  const [unavailable, setUnavailable] = useState(false)
  const [pending, setPending] = useState<NodeId | null>(null)
  const locate = async (id: NodeId) => {
    setPending(id)
    setUnavailable(false)
    try {
      setUnavailable(!await actions.locate(meta.canvasId, id))
    } catch {
      setUnavailable(true)
    } finally {
      setPending(null)
    }
  }
  const row = (id: NodeId, name: string, detail: string) => <div key={id}>
    <span>{name.trim() || t('untitled')}<small>{detail}</small></span>
    <button type="button" disabled={pending !== null} onClick={() => { void locate(id) }}>
      {t(pending === id ? 'locating' : 'locate')}
    </button>
  </div>
  const agent = <small title={callId}>{t('agent')}</small>
  const failure = unavailable && <p role="status">{t('unavailable')}</p>
  if (meta.schema === 'hua.canvas.read.v1') return <details className={css.card}>
    <summary>{agent}{t('read')} · {meta.totalNodes === 1 ? t('oneNode') : t('count').replace('{count}', String(meta.totalNodes))}</summary>
    {meta.nodes.length === 0 && <small>{t('empty')}</small>}
    {meta.nodes.map(node => row(node.id, node.title, t(node.type === 'text' ? 'textNode' : node.type)))}
    {failure}
  </details>
  const added = meta.schema === 'hua.canvas.nodes-added.v1'
  return <section className={css.card}>
    <header><strong>{t(added ? 'added' : 'updated')}{added && ` · ${meta.nodes.length}`}</strong>
      {agent}</header>
    {added ? meta.nodes.map(node => row(node.id, node.title, t('textNode')))
      : row(meta.nodeId, title || meta.nodeId, meta.fields.map(field => t(field)).join(' · '))}
    {failure}
    <Undo canvasId={meta.canvasId} callId={callId} t={t} actions={actions} />
  </section>
}

const reasons = {
  'unknown-call': 'unknownCall', 'history-cleared': 'historyCleared', superseded: 'superseded',
  'already-undone': 'alreadyUndone', undone: 'alreadyUndone', failed: 'undoFailed',
} as const

function Undo({ canvasId, callId, t, actions }: Omit<CardProps, 'meta' | 'title'> & { canvasId: CanvasId }) {
  const [state, setState] = useState<AgentUndoStatus | 'loading' | 'failed'>('loading')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const generation = useRef(0)
  useEffect(() => {
    const refresh = () => {
      setState('loading')
      const current = ++generation.current
      void actions.canUndo(canvasId, callId).then(result => {
        if (generation.current === current) setState(result.ok ? result.value : 'failed')
      }).catch(() => { if (generation.current === current) setState('failed') })
    }
    const unsubscribe = actions.subscribe(canvasId, refresh)
    refresh()
    return () => { generation.current++; unsubscribe() }
  }, [actions, callId, canvasId, retry])
  const undo = async () => {
    if (busy || state !== 'available') return
    const current = ++generation.current
    setBusy(true)
    try {
      const result = await actions.undo(canvasId, callId)
      if (current === generation.current) setState(result.ok ? result.value : 'failed')
    } catch {
      if (current === generation.current) setState('failed')
    } finally {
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

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

function registerCards(ctx: Context): void {
  const listeners = new Map<() => void, CanvasId>()
  const resetListeners = new Set<() => void>()
  const tasks = new TaskProjectionStore()
  ctx.on('hua/canvas/changed', id => {
    for (const [refresh, canvasId] of listeners) if (canvasId === id) refresh()
  })
  ctx.on('connection/reset', () => {
    for (const refresh of listeners.keys()) refresh()
    for (const refresh of resetListeners) refresh()
  })
  const actions: Actions = {
    tasks,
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
    onReset: refresh => {
      resetListeners.add(refresh)
      return () => { resetListeners.delete(refresh) }
    },
    getTask: async (target: CardTaskTarget) => {
      const service = ctx.remote.cardTasks
      if (!service) throw new Error('Task service unavailable')
      return unwrap(await service.get(target))
    },
    retryTask: async (target: CardTaskRetryTarget) => {
      const service = ctx.remote.cardTasks
      if (!service) throw new Error('Task service unavailable')
      return unwrap(await service.retry(target))
    },
    watchTask: (target, onSnapshot, onError) => {
      const service = ctx.remote.cardTasks
      if (!service || typeof service.watch !== 'function') {
        onError()
        return () => {}
      }
      const controller = new AbortController()
      let handle: AsyncIterable<CardTaskSnapshot>
      try {
        handle = service.watch(target, controller.signal)
      } catch {
        if (!controller.signal.aborted) onError()
        return () => {
          controller.abort()
        }
      }
      void (async () => {
        try {
          for await (const snapshot of handle) {
            if (controller.signal.aborted) break
            onSnapshot(snapshot)
          }
          if (!controller.signal.aborted) onError()
        } catch {
          if (!controller.signal.aborted) onError()
        }
      })()
      return () => {
        controller.abort()
      }
    },
  }
  ctx.effect(() => ctx.locale.register('huaCards', { en, zh }), 'hua canvas card dictionaries')
  for (const key of ['canvas_add_nodes', 'canvas_update_node', 'canvas_read', 'generate_image']) {
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
      name: 'tool.call.toolview', key, locale: 'huaCards',
      inject: () => ({ actions }),
    }, Card))
  }
}

/**
 * Register the versioned canvas and generate_image tool views and mount the Host task remote.
 * @param ctx - Cordis Client context.
 * @returns Optional async disposer when this plugin mounts the cardTasks remote client.
 */
export function apply(ctx: Context): Promise<() => Promise<void>> | void {
  if (ctx.remote.cardTasks || typeof ctx.remote.$mount !== 'function') {
    registerCards(ctx)
    return
  }
  return ctx.remote.$mount(cardTasksRemote).then(dispose => {
    ctx.inject(['remote.cardTasks'], registerCards)
    return dispose
  })
}
