/** 第二个线程连接同一 SQLite 文件，收到信号后与主线程同时发起单步 run，验证同键仅派发一次与单活名额互斥。 */
import { parentPort } from 'node:worker_threads'
import { register } from 'tsx/esm/api'

register({ tsconfig: 'tsconfig.base.json' })

const { Context } = await import('@deepseek-ai/cordis')
const { brandString } = await import('@deepseek-ai/dsh-brand')
const { Config, HuaDatabase } = await import('@hua/db')
const { createDocumentsService } = await import('@hua/documents')
const { newChainRunId } = await import('@hua/chains')
const { createPlaybookRunner, PlaybookError } = await import('../src/index.ts')

/** 打开一次独立连接并报价，返回收到开始信号后执行的派发。 */
function prepare({ path, scope, step, requestId, ceiling }) {
  const database = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
  const ctx = new Context()
  ctx.provide('huaDb', database)
  const documents = createDocumentsService(ctx)

  let dispatches = 0
  const runner = createPlaybookRunner({
    ctx,
    database,
    documents,
    canAccess: item => item.kind === scope.kind && item.id === scope.id,
    chains: {
      estimate: () => ceiling,
    },
    playbookChains: {
      run: (_playbookRunId, request) => {
        dispatches += 1
        const id = newChainRunId()
        return {
          id,
          jobId: brandString(`job-${id}`),
          chain: 'screenplay',
          scope: request.scope,
          application: 'playbook',
          status: 'running',
          seq: 2,
          stage: 'running',
          attempt: 1,
          progress: { completed: 0, total: 1 },
        }
      },
    },
    approved: () => true,
    origin: () => ({ author: 'person' }),
  })

  const quote = runner.estimate(step)
  const run = () => {
    try {
      const view = runner.run(step, quote.id, requestId)
      return { ok: true, runId: view.id, state: view.state, dispatches }
    } catch (error) {
      return { ok: false, code: error instanceof PlaybookError ? error.code : 'UNKNOWN', dispatches }
    } finally {
      void ctx.fiber.dispose()
      database.close()
    }
  }
  return { quoteId: quote.id, run }
}

// 模块只加载一次，之后每个任务依次收到任务内容和开始信号。
function serve() {
  parentPort.once('message', job => {
    const { quoteId, run } = prepare(job)
    parentPort.once('message', () => {
      serve()
      parentPort.postMessage(run())
    })
    parentPort.postMessage({ quoteId })
  })
}

serve()
parentPort.postMessage('loaded')
