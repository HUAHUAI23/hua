import type {} from '@hua/chains/remote'
import type {} from '@hua/story-assets/remote'
import { chainTools, type ChainMeta } from './chain.ts'
import { ChainCard, type ChainActions } from './chain-card.tsx'
import { Context } from '@deepseek-ai/cordis'
import type { AgentUndoStatus } from '@hua/canvas/types'
import type { DocumentKind } from '@hua/documents'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@hua/canvas-yjs/remote'
import type {} from '@hua/ui-layout/client'
import type {} from '@hua/ui-media/client'
import cardTasksRemote from '@hua/ui-cards/remote'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { useEffect, useRef, useState } from 'react'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import type {
  AssetNavigateTarget,
  CardAssetTarget,
  CardFlowRunSnapshot,
  CardFlowRunTarget,
  CardTaskRetryTarget,
  CardTaskSnapshot,
  CardTaskTarget,
  DocumentNavigateTarget,
} from '../types.ts'
import type { PlaybookNavigateTarget } from '@hua/ui-playbooks/client'
import { PlaybookCard } from './playbook-card.tsx'
import { PriceMissingNotice, unpricedModel } from './price-missing.tsx'
import type {} from '@hua/ui-settings-models/client'
import { playbookTools } from './playbook.ts'
import { huaApprovalDefinition } from './approval-definition.ts'
import { en, zh, type CanvasCardsLocaleKey } from './locales.ts'
import { routeCanvasCard, type CanvasCardMeta } from './router.ts'
import { AssetChangedCard, type AssetCardActions } from './asset-changed-card.tsx'
import { DocumentChangedCard, type DocumentCardActions } from './document-changed-card.tsx'
import { FlowRunCard, type FlowRunCardActions } from './flow-run-card.tsx'
import { FlowRunProjectionStore } from './flow-projection.ts'
import { GenerationCard, type TaskCardActions } from './generation-card.tsx'
import { splitDefinition } from './split-definition.ts'
import { generationDefinition } from './generation-definition.ts'
import {
  HuaApprovalHistoryCard,
  ACTION_LABEL_KEYS,
  matchHuaSpendApproval,
  SpendApprovalCard,
  SpendApprovalComposer,
  SpendApprovalHistoryView,
} from './spend-approval-card.tsx'
import { TaskProjectionStore } from './task-projection.ts'
import css from './cards.module.css'

export type { AssetNavigateTarget, DocumentNavigateTarget }
export { SpendApprovalCard, SpendApprovalHistoryView }

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Open the story assets board and focus a verified asset.
     * @mode emit
     * @param target - Host-checked asset identifier, scope, and reference key.
     */
    'hua/assets/navigate'(target: AssetNavigateTarget): void
    /**
     * Open the document editor for a verified document.
     * @mode emit
     * @param target - Host-checked document identifier, scope, and optional version.
     */
    'hua/documents/navigate'(target: DocumentNavigateTarget): void
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaCards: CanvasCardsLocaleKey }
}

const ASSETS_PANEL_ID = 'hua-assets' as MainPanelId
const DOCUMENTS_PANEL_ID = 'hua-documents' as MainPanelId

export const inject = ['slots', 'locale', 'remote', 'remote.canvas']

interface Actions extends ChainActions, TaskCardActions, FlowRunCardActions, AssetCardActions, DocumentCardActions {
  editing?(key: string, nodeId?: string): void
  readonly inlineResults?: boolean
  locate(canvasId: CanvasId, nodeId: NodeId, mainConversation?: boolean): Promise<boolean>
  openPlaybook(target: PlaybookNavigateTarget): void
  openModelPrice: (modelKey: string) => void
  canUndo(canvasId: CanvasId, callId: string, seq: number): Promise<RemoteResult<AgentUndoStatus>>
  undo(canvasId: CanvasId, callId: string, seq: number): Promise<RemoteResult<AgentUndoStatus>>
  redo(canvasId: CanvasId, callId: string, seq: number): Promise<RemoteResult<AgentUndoStatus>>
  subscribe(canvasId: CanvasId, refresh: () => void): () => void
}

type Props = ToolCallViewProps & PropsLocale<'huaCards'> & InjectFace<{ actions: Actions }>
const COMPOSE_STATUS_KEYS = {
  queued: 'composeStatusQueued', running: 'composeStatusRunning', succeeded: 'composeStatusSucceeded',
  failed: 'composeStatusFailed', cancelled: 'composeStatusCancelled',
} as const
type CanvasOnlyMeta = Exclude<CanvasCardMeta, ChainMeta | {
  schema: 'hua.generate-image.v1' | 'hua.generate-video.v1' | 'hua.flow.run.v1'
    | 'hua.compose.final-cut.v1' | 'hua.compose.status.v1' | 'hua.compose.cancel.v1'
    | 'hua.playbook.v1' | 'hua.asset.changed.v1' | 'hua.document.changed.v1'
}>
type CardProps = Pick<Props, 't' | 'actions' | 'callId'> & { meta: CanvasOnlyMeta; title: string }

function readDocumentArgString(args: { value(key: string): unknown } | undefined, key: string): string | undefined {
  const value = args?.value(key)
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function readDocumentArgKind(args: { value(key: string): unknown } | undefined): DocumentKind | undefined {
  const value = args?.value('kind')
  return value === 'script' || value === 'storyboard' || value === 'text' ? value : undefined
}

function readDocumentArgExpectedVersion(args: { value(key: string): unknown } | undefined): number | undefined {
  const value = args?.value('expectedVersion')
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : undefined
}

function PreviewCut({ id, actions, t }: { id: MediaObjectId; actions: Actions; t: Props['t'] }) {
  const [failed, setFailed] = useState(false)
  const open = () => {
    try {
      setFailed(!actions.openMedia?.({ source: 'card', items: [{ kind: 'video', mediaId: id }] }))
    } catch {
      setFailed(true)
    }
  }
  return <footer>
    <button type="button" onClick={open}>{t('previewCut')}</button>
    {failed && <small role="alert">{t('previewFailed')}</small>}
  </footer>
}

/**
 * Use the owner-supplied generic row for pending calls, errors and unsupported results.
 * @param props - tool call view props, locale binding, and injected Host actions.
 * @returns Versioned tool card or the generic Harness fallback row.
 */
export function Card(props: Props) {
  const target = props.phase !== 'result' && props.toolName === 'canvas_update_node'
    ? props.block.args.value('nodeId') : undefined
  const { actions, sessionId, callId } = props
  useEffect(() => {
    if (!actions.editing || typeof target !== 'string' || !target) return
    const key = JSON.stringify([sessionId, callId])
    actions.editing(key, target)
    return () => { actions.editing?.(key) }
  }, [actions, sessionId, callId, target])
  if (props.phase !== 'result') return props.fallback
  if (props.block.isError) {
    const model = unpricedModel(props.block)
    return model === undefined ? props.fallback : <>
      {props.fallback}
      <PriceMissingNotice model={model} open={props.actions.openModelPrice} t={props.t} />
    </>
  }
  const meta = routeCanvasCard(props.toolName, props.block.meta)
  if (!meta) return props.fallback
  if ('chains' in meta || 'chain' in meta) {
    const locale = props.block.args.value('locale') === 'en' ? 'en' : 'zh-Hans'
    return <ChainCard key={props.callId} meta={meta} locale={locale} session={props.sessionId} t={props.t} actions={props.actions} />
  }
  if (meta.schema === 'hua.playbook.v1') {
    return <PlaybookCard key={props.callId} meta={meta} callId={props.callId} t={props.t} actions={props.actions} />
  }
  if (meta.schema === 'hua.canvas.split.v1' && props.actions.inlineResults) return props.fallback
  if (meta.schema === 'hua.generate-image.v1' || meta.schema === 'hua.generate-video.v1') {
    if (props.actions.inlineResults) return props.fallback
    return <GenerationCard session={props.sessionId} key={props.callId} meta={meta} callId={props.callId} t={props.t} actions={props.actions} />
  }
  if (meta.schema === 'hua.compose.final-cut.v1' || meta.schema === 'hua.compose.status.v1' || meta.schema === 'hua.compose.cancel.v1') {
    const { t } = props
    const { stage, completed, total } = meta.progress
    const cancelling = meta.schema === 'hua.compose.cancel.v1' && (meta.status === 'queued' || meta.status === 'running')
    return (
      <section className={css.card} data-task-id={meta.taskId} data-task-status={meta.status} data-card-kind="compose">
        <header>
          <strong>{t('composeFinalCut')} · {t(cancelling ? 'composeCancelling' : COMPOSE_STATUS_KEYS[meta.status])}</strong>
          <small title={props.callId}>{t('agent')}</small>
        </header>
        {meta.schema === 'hua.compose.final-cut.v1' && (
          <small>{t('composeDetails', { shots: String(meta.shotCount), size: meta.outputSize })}</small>
        )}
        <small>{t('composeProgress', {
          stage: t(`composeStage_${stage}`), completed: String(completed), total: String(total),
          seconds: (meta.durationMs / 1000).toFixed(1),
        })}</small>
        {meta.error && <p>{meta.error.code} · {t(`composeStage_${meta.error.stage}`)}
          {meta.error.itemIndex !== undefined && t('composeItem', { index: String(meta.error.itemIndex) })}</p>}
        {meta.outputMediaId && <small>{t('composeMedia')} <code className={css.mediaId}>{meta.outputMediaId}</code></small>}
        <details>
          <summary>{t('composeTask')}</summary>
          <code className={css.mediaId}>compose_status · {meta.taskId}</code>
          {meta.schema === 'hua.compose.final-cut.v1' && <small>{t('composeJob')} · {meta.jobId}</small>}
        </details>
        {meta.outputMediaId && <PreviewCut key={meta.outputMediaId} id={meta.outputMediaId} actions={props.actions} t={t} />}
      </section>
    )
  }
  if (meta.schema === 'hua.flow.run.v1') {
    return <FlowRunCard key={props.callId} meta={meta} callId={props.callId} t={props.t} actions={props.actions} />
  }
  if (meta.schema === 'hua.asset.changed.v1') {
    return <AssetChangedCard sessionId={props.sessionId} key={props.callId} meta={meta} callId={props.callId} t={props.t} actions={props.actions} />
  }
  if (meta.schema === 'hua.document.changed.v1') {
    return (
      <DocumentChangedCard
        key={props.callId}
        meta={meta}
        initialTitle={readDocumentArgString(props.block.args, 'title')}
        initialKind={readDocumentArgKind(props.block.args)}
        previousVersion={readDocumentArgExpectedVersion(props.block.args)}
        callId={props.callId}
        t={props.t}
        actions={props.actions}
      />
    )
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

const UPDATED_FIELD_KEYS: Readonly<Record<string, CanvasCardsLocaleKey>> = {
  title: 'title',
  text: 'text',
  frame: 'frame',
  prompt: 'prompt',
  model: 'model',
  params: 'params',
  mediaSlots: 'mediaSlots',
  selectedOutput: 'selectedOutput',
  media: 'media',
  crop: 'crop',
  annotate: 'annotate',
  collage: 'collage',
  documentId: 'documentId',
}

function CanvasCard({ meta, title, t, actions, callId }: CardProps) {
  const [unavailable, setUnavailable] = useState(false)
  const [pending, setPending] = useState<NodeId | null>(null)
  const locate = async (canvasId: CanvasId, id: NodeId) => {
    setPending(id)
    setUnavailable(false)
    try {
      const found = meta.schema === 'hua.canvas.split.v1'
        ? await actions.locate(canvasId, id, true)
        : await actions.locate(canvasId, id)
      setUnavailable(!found)
    } catch {
      setUnavailable(true)
    } finally {
      setPending(null)
    }
  }
  const agent = <small title={callId}>{t('agent')}</small>
  const failure = unavailable && <p role="status">{t('unavailable')}</p>
  if (meta.schema === 'hua.canvas.split.v1') return <section className={css.card} data-call-id={callId} data-card-kind="split">
    <header><strong>{t(meta.status === 'existing' ? 'splitExisting' : meta.status === 'updated' ? 'splitUpdated' : 'splitCreated')} · {meta.canvases.length}</strong>{agent}</header>
    {meta.canvases.map(({ canvasId, nodeId, title }, index) => <div key={canvasId}>
      <span>{index + 1}. {title}</span>
      {nodeId ? <button type="button" disabled={pending !== null} aria-label={t('splitOpen').replace('{title}', title)}
        onClick={() => { void locate(canvasId, nodeId) }}>
        {t(pending === nodeId ? 'locating' : 'splitOpenAction')}
      </button> : <small>{t('splitMissing')}</small>}
    </div>)}
    {meta.status === 'existing' ? <small>{t(meta.copyOnly ? 'splitCopyOnly' : 'splitChoose')}</small> : meta.gaps.map(gap =>
      <small key={gap.start}>{t('splitGap').replace('{start}', String(gap.start)).replace('{end}', String(gap.end - 1)).replace('{count}', String(gap.characters))}</small>)}
    {failure}
  </section>
  const row = (id: NodeId, name: string | undefined, detail: string) => <div key={id}>
    <span className={name === undefined ? css.nodeId : undefined} title={name === undefined ? id : undefined}>
      {name === undefined ? id : name.trim() || t('untitled')}<small>{detail}</small>
    </span>
    <button type="button" disabled={pending !== null} onClick={() => { void locate(meta.canvasId, id) }}>
      {t(pending === id ? 'locating' : 'locate')}
    </button>
  </div>
  if (meta.schema === 'hua.canvas.read.v1') return <details className={css.card} data-call-id={callId}>
    <summary>{agent}{t('read')} · {meta.totalNodes === 1 ? t('oneNode') : t('count').replace('{count}', String(meta.totalNodes))}</summary>
    {meta.nodes.length === 0 && <small>{t('empty')}</small>}
    {meta.nodes.map(node => row(node.id, node.title, t(node.type === 'text' ? 'textNode' : node.type)))}
    {failure}
  </details>
  const added = meta.schema === 'hua.canvas.nodes-added.v1'
  const editedMediaId = meta.schema === 'hua.canvas.node-updated.v1' ? meta.mediaId : undefined
  return <section className={css.card} data-call-id={callId}>
    <header><strong>{t(added ? 'added' : 'updated')}{added && ` · ${meta.nodes.length}`}</strong>
      {agent}</header>
    {added ? meta.nodes.map(node => row(node.id, node.title, t(node.type === 'text' ? 'textNode' : node.type)))
      : row(meta.nodeId, title || undefined, meta.fields.map(field => {
        const key = UPDATED_FIELD_KEYS[field]
        return key ? t(key) : field
      }).join(' · '))}
    {editedMediaId && (
      <button
        type="button"
        className={css.thumbButton}
        aria-label={t('openViewer')}
        onClick={() => {
          actions.openMedia?.({
            items: [{
              mediaId: editedMediaId,
              kind: 'image',
              ...(title ? { title } : {}),
            }],
            index: 0,
            source: 'card',
          })
        }}
      >
        <img className={css.assetThumb} src={`/hua/media/${encodeURIComponent(editedMediaId)}?v=thumb&rev=1`} alt={title || t(!added && meta.fields.includes('collage') ? 'collage' : !added && meta.fields.includes('annotate') ? 'annotate' : 'crop')} />
      </button>
    )}
    {failure}
    <CallHistory canvasId={meta.canvasId} seq={meta.seq} callId={callId} t={t} actions={actions} />
  </section>
}

const reasons = {
  'unknown-call': 'unknownCall', 'history-cleared': 'historyCleared', superseded: 'superseded',
  'already-undone': 'alreadyUndone', undone: 'alreadyUndone', failed: 'undoFailed',
} as const

function CallHistory({ canvasId, callId, seq, t, actions }: Omit<CardProps, 'meta' | 'title'> & { canvasId: CanvasId; seq: number }) {
  const [state, setState] = useState<AgentUndoStatus | 'loading' | 'failed'>('loading')
  const [busy, setBusy] = useState<'undo' | 'redo' | null>(null)
  const [retry, setRetry] = useState(0)
  const generation = useRef(0)
  useEffect(() => {
    const refresh = () => {
      setState('loading')
      const current = ++generation.current
      void actions.canUndo(canvasId, callId, seq).then(result => {
        if (generation.current === current) setState(result.ok ? result.value : 'failed')
      }).catch(() => { if (generation.current === current) setState('failed') })
    }
    const unsubscribe = actions.subscribe(canvasId, refresh)
    refresh()
    return () => { generation.current++; unsubscribe() }
  }, [actions, callId, canvasId, seq, retry])
  const action = state === 'undone' || state === 'already-undone' ? 'redo' : 'undo'
  const enabled = state === 'available' || action === 'redo'
  const submit = async () => {
    if (busy || !enabled) return
    const current = ++generation.current
    setBusy(action)
    try {
      const result = await actions[action](canvasId, callId, seq)
      if (current === generation.current) setState(result.ok ? result.value : 'failed')
    } catch {
      if (current === generation.current) setState('failed')
    } finally {
      setBusy(null)
    }
  }
  const label = busy ? t(busy === 'redo' ? 'redoing' : 'undoing')
    : state === 'loading' ? t('checkingUndo') : t(action)
  return <footer>
    {state !== 'loading' && state !== 'available' && <small role="status">{t(reasons[state])}</small>}
    {state === 'failed' ? <button type="button" onClick={() => { setRetry(value => value + 1) }}>{t('retry')}</button>
      : <button type="button" disabled={busy !== null || !enabled} onClick={() => { void submit() }}>{label}</button>}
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
  const assetListeners = new Set<() => void>()
  ctx.on('hua/story-assets/changed', () => {
    for (const refresh of assetListeners) refresh()
  })
  const flows = new FlowRunProjectionStore()
  ctx.on('hua/canvas/changed', id => {
    for (const [refresh, canvasId] of listeners) if (canvasId === id) refresh()
  })
  ctx.on('connection/reset', () => {
    for (const refresh of listeners.keys()) refresh()
    for (const refresh of resetListeners) refresh()
  })
  const actions: Actions = {
    editing: (key, nodeId) => { ctx.emit('hua/canvas/agent-edit', nodeId ? { key, nodeId } : { key }) },
    results: {
      async edit(sessionId, canvasId, nodeId, label, ref) {
        const result = await ctx.bail('hua/canvas/reference-nodes', {
          sessionId, canvasId,
          nodes: [{ nodeId, title: label, reference: { source: 'canvasNode', ref, label, clipboardText: ref } }],
        })
        return result?.ok === true
      },
      async regenerate(sessionId, prompt) {
        const binding = ctx.get('sessions')?.binding(sessionId)
        if (!binding) throw new Error('HUA_SESSION_UNAVAILABLE')
        unwrap(await binding.session.prompt([{ type: 'text', text: prompt }], 'queue'))
      },
      async createAsset(canvasId, type, name, videoMediaId) {
        const canvas = unwrap(await ctx.remote.canvas.list(undefined)).items.find(item => item.id === canvasId)
        if (!canvas) throw new Error('HUA_CANVAS_NOT_FOUND')
        const asset = unwrap(await ctx.remote.storyAssets.upsert(
          canvas.projectId ? { kind: 'project', id: canvas.projectId } : { kind: 'canvas', id: canvasId },
          { name, type, createOnly: true, ...(videoMediaId && { videoMediaId }) },
        ))
        return asset.defaultVariantId
      },
      async attachImage(variant, mediaId) {
        unwrap(await ctx.remote.storyAssets.addImage(variant, { mediaId, isPrimary: true }))
      },
    },
    get inlineResults() { return !!ctx.get('uiConversation') },
    listAssets: async scope => unwrap(await ctx.remote.storyAssets.list(scope, undefined)),
    onAssetsChanged: refresh => {
      assetListeners.add(refresh)
      return () => { assetListeners.delete(refresh) }
    },
    openPrompt: (ability, locale) => { ctx.emit('hua/prompts/open', ability, locale) },
    watchChain: (session, id, signal) => ctx.remote.chains.watch(session, id, signal),
    cancelChain: async (session, id) => { unwrap(await ctx.remote.chains.cancel(session, id)) },
    adjustDurations: async (session, id) => unwrap(await ctx.remote.chains.adjustDurations(session, id)),
    applyChain: async (session, id, selection) => { unwrap(await ctx.remote.chains.apply(session, id, selection)) },
    openPlaybook: target => { ctx.emit('hua/playbooks/navigate', target) },
    openModelPrice: modelKey => { ctx.emit('hua/models/open-price', modelKey) },
    tasks,
    flows,
    canUndo: (canvasId, callId, seq) => ctx.remote.canvas.canUndoAgentCall({ canvasId }, callId, seq),
    undo: (canvasId, callId, seq) => ctx.remote.canvas.undoAgentCall({ canvasId }, callId, seq),
    redo: (canvasId, callId, seq) => ctx.remote.canvas.redoAgentCall({ canvasId }, callId, seq),
    locate: async (canvasId, nodeId, mainConversation) => {
      const result = await ctx.remote.canvas.hasNode({ canvasId }, nodeId)
      if (!result.ok || !result.value) return false
      ctx.emit('hua/canvas/navigate', { canvasId, nodeId, ...(mainConversation && { mainConversation }) })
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
    openMedia: request => {
      const media = ctx.get('huaMedia')
      if (media) {
        media.open(request)
        return true
      }
      ctx.emit('hua/media/open', request)
      return false
    },
    getAsset: async (target: CardAssetTarget) => unwrap(await ctx.remote.cardTasks.getAsset(target)),
    locateAsset: async (target: CardAssetTarget) => {
      const result = await ctx.remote.cardTasks.getAsset(target)
      if (!result.ok || !result.value) return false
      ctx.emit('hua/assets/navigate', {
        assetId: result.value.assetId,
        scope: result.value.scope,
        ref: result.value.ref,
      })
      ctx.get('layout')?.selectPanel(ASSETS_PANEL_ID)
      return true
    },
    getDocument: async (documentId) => unwrap(await ctx.remote.cardTasks.getDocument(documentId)),
    openDocument: async (documentId, version) => {
      const result = await ctx.remote.cardTasks.getDocument(documentId)
      if (!result.ok || !result.value) return false
      ctx.emit('hua/documents/navigate', {
        documentId: result.value.documentId,
        scope: result.value.scope,
        ...(version === undefined ? {} : { version }),
      })
      ctx.get('layout')?.selectPanel(DOCUMENTS_PANEL_ID)
      return true
    },
    getTask: async (target: CardTaskTarget) => unwrap(await ctx.remote.cardTasks.get(target)),
    retryTask: async (target: CardTaskRetryTarget) => unwrap(await ctx.remote.cardTasks.retry(target)),
    cancelTask: async (target: CardTaskTarget) => unwrap(await ctx.remote.cardTasks.cancel(target)),
    watchTask: (target, onSnapshot, onError) => {
      const controller = new AbortController()
      let handle: AsyncIterable<CardTaskSnapshot>
      try {
        handle = ctx.remote.cardTasks.watch(target, controller.signal)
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
    getFlowRun: async (target: CardFlowRunTarget) => unwrap(await ctx.remote.cardTasks.getFlowRun(target)),
    cancelFlowRun: async (target: CardFlowRunTarget) => unwrap(await ctx.remote.cardTasks.cancelFlowRun(target)),
    watchFlowRun: (target, onSnapshot, onError) => {
      const controller = new AbortController()
      let handle: AsyncIterable<CardFlowRunSnapshot>
      try {
        handle = ctx.remote.cardTasks.watchFlowRun(target, controller.signal)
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
  const locate = (canvasId: CanvasId, nodeId: NodeId) => actions.locate(canvasId, nodeId)
  ctx.effect(() => ctx.locale.register('huaCards', { en, zh }), 'hua canvas card dictionaries')
  for (const key of new Set([
    'split_text_to_canvases',
    'canvas_add_nodes',
    'canvas_update_node',
    'canvas_read',
    ...Object.keys(ACTION_LABEL_KEYS),
    ...playbookTools,
    ...chainTools,
    'compose_final_cut',
    'compose_status',
    'compose_cancel',
    'create_asset',
    'update_asset',
    'asset_upsert',
    'asset_attach_image',
    'doc_create',
    'doc_save',
  ])) {
    const label = ACTION_LABEL_KEYS[key]
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
      name: 'tool.call.toolview', key, locale: 'huaCards',
      ...(label && { label: () => ctx.locale.bind('huaCards')(label) }),
      inject: () => ({ actions }),
    }, Card))
  }
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node', key: 'hua-generation', locale: 'huaCards',
  }, function GenerationResult({ node, t, sessionId }: PropsRuntime<'conversation.chat.node', 'hua-generation'> & PropsLocale<'huaCards'>) {
    return <GenerationCard session={sessionId} key={node.id} meta={node.data} callId={node.id} t={t} actions={actions} />
  }))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node', key: 'hua-split', locale: 'huaCards',
  }, function SplitResult({ node, t }: PropsRuntime<'conversation.chat.node', 'hua-split'> & PropsLocale<'huaCards'>) {
    return <CanvasCard key={node.id} title="" meta={node.data} callId={node.id} t={t} actions={actions} />
  }))
  const uiConversation = ctx.get('uiConversation')
  if (uiConversation) {
    ctx.effect(() => uiConversation.events.register(huaApprovalDefinition), 'hua spend approval conversation node')
    ctx.effect(() => uiConversation.events.register(splitDefinition), 'hua split conversation node')
    ctx.effect(() => uiConversation.events.register(generationDefinition), 'hua generation conversation node')
  } else if (ctx.on === Context.prototype.on) {
    ctx.inject(['uiConversation'], (scope) => {
      scope.effect(() => scope.uiConversation.events.register(huaApprovalDefinition), 'hua spend approval conversation node')
      scope.effect(() => scope.uiConversation.events.register(splitDefinition), 'hua split conversation node')
      scope.effect(() => scope.uiConversation.events.register(generationDefinition), 'hua generation conversation node')
    })
  }
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'hua-approval',
    locale: 'huaCards',
    inject: () => ({ locate }),
  }, HuaApprovalHistoryCard))
  const lookupDurableApproval = (sessionId: string, callId: string) => {
    const conversation = ctx.get('uiConversation')
    if (!conversation) return undefined
    try {
      const chat = conversation.binding(sessionId as SessionId).target('chat').getSnapshot()
      if (!chat) return undefined
      for (const node of chat.nodes.values()) {
        if (node.kind === 'hua-approval') {
          const approvalNode = node as ChatNode<'hua-approval'>
          if (approvalNode.data.callId === callId) return approvalNode.data
        }
      }
    } catch (_error) {
      // Session may not be bound to Conversation assembly yet; the composer waits for the targets before enabling approval.
    }
    return undefined
  }
  ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer',
    priority: 0,
    select: ({ pendingInteraction }: ComposerChainProps) => matchHuaSpendApproval(pendingInteraction, lookupDurableApproval),
    locale: 'huaCards',
    inject: () => ({ locate }),
  }, SpendApprovalComposer))
}

/**
 * Mount the Host task remote, then register the tool views once the chains remote is mounted by its owning plugin.
 * @param ctx - Cordis Client context.
 * @returns Async disposer releasing the cardTasks remote client.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const dispose = await ctx.remote.$mount(cardTasksRemote)
  ctx.inject(['remote.cardTasks', 'remote.chains', 'remote.storyAssets'], registerCards)
  return dispose
}
