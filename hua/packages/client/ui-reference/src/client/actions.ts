/** 画布拥有上传节点，主会话拥有分析。释放面板只释放会话引用。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-api-job-controller/client'
import type { ChainRunId, RemoteChainRequest } from '@hua/chains/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@hua/canvas-yjs/remote'
import type {} from '@hua/ui-layout/client'
import type {} from '@hua/ui-layout-host/remote'
import type {} from '@hua/reference-video-local/remote'
import type {} from '@hua/ui-settings-models/client'
import type { PanelEdit, Offer, Proposal } from '@hua/reference-video-local/types'
import { LocalUploadMediaSchema } from '@hua/contracts'
import { uuidv7, type CanvasId, type NodeId } from '@hua/ids'
import { CANVAS_UPLOAD_PATH } from '@hua/ui-canvas/types'

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw Object.assign(new Error(result.error.code), { details: result.error.details })
  return result.value
}

export function createPanelActions(ctx: Context) {
  const remote = ctx.remote.reference
  return {
    canvases: async () => (await ctx.remote.canvas.list().then(unwrap)).items,
    reset: (listener: () => void) => ctx.on('connection/reset', listener),
    async connect(canvasId: CanvasId) {
      const { sessionId } = await ctx.remote.canvasLayout.ensureMainSession({ canvasId }).then(unwrap)
      const ref = ctx.sessions.retain(sessionId, { source: 'mainView', facets: { conversation: true } })
      try {
        await ref.ready
      } catch (error) {
        ref.release()
        throw error
      }
      return {
        canvasId,
        async insert(runId: ChainRunId) {
          const receipt = await ctx.remote.chains.apply(sessionId, runId, { kind: 'all' }).then(unwrap)
          if (receipt.kind !== 'plan' || receipt.result.canvasId !== canvasId || receipt.runId !== runId) {
            throw new Error('HUA_CHAIN_OUTCOME_UNKNOWN')
          }
          return receipt.result
        },
        preview(nodeId: NodeId) { ctx.emit('hua/canvas/navigate', { canvasId, nodeId }) },
        quoteCompile: (input: CompileRequest) => ctx.remote.chains.estimate(sessionId, input).then(unwrap),
        async compile(input: CompileRequest, signal: AbortSignal) {
          const chain = ctx.remote.chains
          const run = await chain.run(sessionId, input).then(unwrap)
          for await (const snapshot of chain.watch(sessionId, run.id, signal)) {
            if (snapshot.outcome) return snapshot.outcome
          }
          throw new Error('HUA_CHAIN_INTERRUPTED')
        },
        release: () => { ref.release() },
        openModelPrice: (modelKey: string) => { ctx.emit('hua/models/open-price', modelKey) },
        watch: (signal: AbortSignal): AsyncIterable<'catalog' | 'progress'> => remote.watch(sessionId, signal),
        list: () => remote.list(sessionId).then(unwrap),
        async upload(file: File) {
          const response = await fetch(CANVAS_UPLOAD_PATH, { method: 'POST', body: file })
          if (!response.ok) throw new Error('HUA_REF_INVALID_SOURCE')
          const media = LocalUploadMediaSchema.parse(await response.json())
          if (media.kind !== 'video') throw new Error('HUA_REF_INVALID_SOURCE')
          const title = file.name.trim().slice(0, 200) || media.mediaObjectId
          await ctx.remote.canvas.edit({ canvasId }, {
            op: 'add_node', node: { nodeType: 'local_upload', title, media: { ...media, name: title } }, x: 0, y: 0,
          }).then(unwrap)
          return media.mediaObjectId
        },
        attach: (media: string, doc: string, title: string) => remote.attach(sessionId, media, doc, title).then(unwrap),
        read: (id: string) => remote.read(sessionId, id).then(unwrap),
        readEditor: (id: string) => remote.readEditor(sessionId, id).then(unwrap),
        compare: (id: string, version: number, edits: PanelEdit[]) => remote.previewSave(sessionId, id, version, edits).then(unwrap),
        save: (id: string, version: number, edits: PanelEdit[]) => remote.save(sessionId, id, version, edits).then(unwrap),
        sample: (id: string, start: number, end: number) => remote.sample(sessionId, id, start, end).then(unwrap),
        estimate: (input: Proposal) => remote.estimate(sessionId, input).then(unwrap),
        analyze: (input: Proposal, offer: Offer) => remote.analyze(sessionId, input, offer, uuidv7()).then(unwrap),
        cancel: (runId: string) => remote.cancel(sessionId, runId).then(unwrap),
      }
    },
  }
}

export type CompileRequest = Extract<RemoteChainRequest, { chain: 'shots_compile' }>
export type PanelActions = ReturnType<typeof createPanelActions>
export type Connection = Awaited<ReturnType<PanelActions['connect']>>

/** @param cause - 带 Remote 错误详情的失败。
 * @returns 因缺价失败时的 `provider/model`。
 */
export function unpricedModel(cause: unknown): string | undefined {
  if (typeof cause !== 'object' || cause === null || !('details' in cause)) return
  const { details } = cause
  if (typeof details !== 'object' || details === null || !('priceMissing' in details) || !('model' in details)) return
  return details.priceMissing === true && typeof details.model === 'string' ? details.model : undefined
}
