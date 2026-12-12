import { useRef } from 'react'
import { refreshScreenwritingExceptBodies } from '../domain/script-refresh'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ReopenScriptStageInput, RunScriptStepInput, ScriptOverview, ScriptStageRun } from '@mina/contracts/modules/screenwriting'
import { screenwritingClient } from '../api/screenwriting.client'
import { screenwritingKeys } from '../api/keys'
import { rebaseBlockingStage } from '../domain/session-presentation'
import { ApiClientError } from '../../../lib/http'

type Continuation = {
  scriptId: string
  afterStage: number
  target?: ScriptOverview['stages'][number]
  reopen?: ReopenScriptStageInput
  run?: ScriptStageRun
  generation?: RunScriptStepInput
}

/** Only explicit confirmation or restoration advances recovery; browsing never runs a model. */
export function useRecoveryContinuation(scriptId: string, onEnter: (run: ScriptStageRun) => Promise<unknown>) {
  const client = useQueryClient()
  const pending = useRef<Continuation | undefined>(undefined)
  const mutation = useMutation({
    retry: false,
    mutationFn: async (job: Continuation) => {
      while (true) {
        if (!job.target) {
          const { item } = await screenwritingClient.scripts.overview(job.scriptId)
          const index = item.stages.findIndex(stage => stage.stage === job.afterStage)
          if (index < 0 || item.stages[index]?.status !== 'stage_done') return
          const target = item.stages.slice(index + 1).find(stage => stage.status !== 'idle')
          if (!target || target.status !== 'needs_rebase' || rebaseBlockingStage(item.stages, target.stage)) return
          job.target = target
        }
        if (!job.run) {
          if (!job.reopen) {
            const { stageRun } = await screenwritingClient.stages.checks(job.scriptId, job.target.stage)
            if (stageRun.status !== 'needs_rebase') return
            const request = { toStep: job.target.steps[0]?.no ?? 1, requestId: crypto.randomUUID(),
              expectedStateRevision: stageRun.stateRevision!, expectedPendingStepRunId: stageRun.pendingStepRunId ?? null }
            const preview = await screenwritingClient.stages.previewReopen(job.scriptId, job.target.stage, request)
            job.reopen = { ...request, previewFingerprint: preview.fingerprint }
          }
          // Keep the request after a lost response so retry cannot reopen the stage twice.
          job.run = (await screenwritingClient.stages.reopen(job.scriptId, job.target.stage, job.reopen)).item
          await client.invalidateQueries({ queryKey: screenwritingKeys.script(job.scriptId) })
        }
        await onEnter(job.run)
        job.generation ??= { requestId: crypto.randomUUID(), expectedStateRevision: job.run.stateRevision! }
        const result = await screenwritingClient.stages.run(job.scriptId, job.target.stage, job.generation)
        await refreshScreenwritingExceptBodies(client)
        if (result.stageRun.status === 'running') {
          job.run = result.stageRun
          delete job.generation
          continue
        }
        if (result.stageRun.status !== 'stage_done') return
        job.afterStage = result.stageRun.stage
        delete job.target; delete job.reopen; delete job.run; delete job.generation
      }
    },
    onSuccess: () => { pending.current = undefined },
    onError: (error, job) => {
      if (!job.run && error instanceof ApiClientError && error.status === 409) delete job.reopen
    },
    onSettled: () => refreshScreenwritingExceptBodies(client),
  })
  const continueAfter = (stage: number) => {
    if (mutation.isPending) return
    const job = { scriptId, afterStage: stage }
    pending.current = job
    mutation.mutate(job)
  }
  return {
    ...mutation,
    continueAfter,
    retry: () => { if (pending.current?.scriptId === scriptId && !mutation.isPending) mutation.mutate(pending.current) },
    clear: () => { pending.current = undefined; mutation.reset() },
    hasError: mutation.isError && pending.current?.scriptId === scriptId,
  }
}
