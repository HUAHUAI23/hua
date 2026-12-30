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
import type { PanelEdit, BriefEdit } from '@hua/reference-video-local/types'
import type { CanvasId, NodeId } from '@hua/ids'

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw Object.assign(new Error(result.error.code), { details: result.error.details })
  return result.value
}

export function createPanelActions(ctx: Context) {
  const remote = ctx.remote.reference
  return {
    canvases: async () => (await ctx.remote.canvas.list(undefined).then(unwrap)).items,
    reset: (listener: () => void) => ctx.on('connection/reset', listener),
    async connect(canvasId: CanvasId, expectedSession: string, signal: AbortSignal) {
      const { sessionId } = await ctx.remote.canvasLayout.ensureMainSession({ canvasId }).then(unwrap)
      if (sessionId !== expectedSession) throw new Error('HUA_REF_NOT_FOUND')
      const listed = ctx.bail('hua/workspace/wait-for-session', sessionId, signal)
      if (!listed) throw new Error('HUA_REF_NOT_FOUND')
      await listed
      signal.throwIfAborted()
      const ref = ctx.sessions.retain(sessionId, { source: 'mainView', facets: { conversation: true } })
      try {
        await ref.ready
      } catch (error) {
        ref.release()
        throw error
      }
      return {
        canvasId,
        async readPlan(runId: ChainRunId) {
          const outcome = await ctx.remote.chains.outcome(sessionId, runId).then(unwrap)
          if (outcome?.runId !== runId || outcome.status !== 'succeeded' || outcome.candidate.chain !== 'shots_compile') {
            throw new Error('HUA_CHAIN_OUTCOME_UNKNOWN')
          }
          return outcome
        },
        async adjustDurations(runId: ChainRunId) {
          const { outcome } = await ctx.remote.chains.adjustDurations(sessionId, runId).then(unwrap)
          if (outcome?.runId !== runId || outcome.status !== 'succeeded' || outcome.candidate.chain !== 'shots_compile') {
            throw new Error('HUA_CHAIN_OUTCOME_UNKNOWN')
          }
          return outcome
        },
        async insert(runId: ChainRunId) {
          const receipt = await ctx.remote.chains.apply(sessionId, runId, { kind: 'all' }).then(unwrap)
          if (receipt.kind !== 'plan' || receipt.result.canvasId !== canvasId || receipt.runId !== runId) {
            throw new Error('HUA_CHAIN_OUTCOME_UNKNOWN')
          }
          return receipt.result
        },
        preview(nodeId: NodeId) { ctx.emit('hua/canvas/navigate', { canvasId, nodeId }) },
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
        readBrief: (id: string) => remote.readBrief(sessionId, id).then(unwrap),
        saveBrief: (id: string, brief: BriefEdit) => remote.saveBrief(sessionId, id, brief).then(unwrap),
        read: (id: string) => remote.read(sessionId, id).then(unwrap),
        readEditor: (id: string) => remote.readEditor(sessionId, id).then(unwrap),
        compare: (id: string, version: number, edits: PanelEdit[]) => remote.previewSave(sessionId, id, version, edits).then(unwrap),
        save: (id: string, version: number, edits: PanelEdit[]) => remote.save(sessionId, id, version, edits).then(unwrap),
        cancel: (runId: string) => remote.cancel(sessionId, runId).then(unwrap),
      }
    },
  }
}

export type CompileRequest = Extract<RemoteChainRequest, { chain: 'shots_compile' }>
export type PanelActions = ReturnType<typeof createPanelActions>
export type Connection = Awaited<ReturnType<PanelActions['connect']>>
