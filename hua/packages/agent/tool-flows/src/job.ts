/** 一个流程对应一个会话 Job，成员状态仍由 Flows 持有。 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JobOutcome } from '@deepseek-ai/dsh-jobs'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { FlowError, type FlowRun } from '@hua/flows'
import type { Quote } from './quote.ts'

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    'hua-flow': 'hua-flow'
  }
}

/** 先通过 Job 准入，再同步提交一次已批准的运行。 */
export function start(ctx: Context, approved: Quote, exec: ToolExecution) {
  const { canvasId, sessionId, target, id } = approved
  const { callId, rootCallId } = exec
  let accepted: FlowRun | undefined
  try {
    const jobId = ctx.jobs.start({
      owner: sessionId, kind: 'hua-flow', label: `画布流程 ${id}`, toolCall: { callId, rootCallId },
      run(handle) {
        const run = ctx.flows.run(canvasId, target, { author: 'agent', sessionId, callId }, {
          estimates: new Map(approved.items.map(item => [item.id, {
            ...item.estimate,
            ...(item.spec && { spec: item.spec }),
            model: item.draft.model,
            params: item.params,
          }])),
        })
        accepted = run
        const { promise: done, resolve } = Promise.withResolvers<JobOutcome>()
        let closed = false
        let cancelling = false
        function finish(outcome: JobOutcome) {
          if (closed) return
          closed = true
          void release()
          resolve(outcome)
        }
        function update({ status }: FlowRun) {
          if (status === 'running') handle.updateProgress(run.id)
          else finish({
            status: status === 'succeeded' ? 'completed' : status === 'cancelled' ? 'killed' : 'failed',
            detail: `${run.id} ${status}`,
          })
        }
        const stop = ctx.on('hua/canvas/run-state', view => {
          if (view.id === run.id) update(view)
        })
        const release = ctx.effect(() => () => {
          stop()
          if (!closed) {
            closed = true
            resolve({ status: 'failed', detail: `${run.id} 已停止跟踪，请用 flow_status 核实。` })
          }
        }, 'hua-flow monitor')
        update(run)
        return {
          done,
          cancel(reason) {
            if (reason === 'owner disposed' || reason === 'jobs service disposed') {
              void release()
            } else if (!closed && !cancelling) {
              cancelling = true
              void ctx.flows.cancel(run.id).catch(() => {
                finish({ status: 'failed', detail: `${run.id} 未确认取消，请用 flow_status 核实。` })
              })
            }
          },
        }
      },
    })
    if (accepted) return { run: accepted, jobId }
  } catch (error) {
    if (error instanceof FlowError && ['HUA_FLOW_TARGET_INVALID', 'HUA_FLOW_CYCLE_DETECTED'].includes(error.code)) {
      throw new HarnessError('请用 canvas_read 检查流程组和环路。', error.code)
    }
    ctx.logger('hua-tool-flows').warn('无法确认流程提交状态', { canvasId, callId })
  }
  throw new HarnessError('无法确认流程是否已提交，请在画布核实，勿自动重试。', 'HUA_FLOW_SUBMISSION_UNKNOWN')
}
