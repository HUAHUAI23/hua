/** 第二个线程连接同一 SQLite 文件，收到信号后与主线程同时发起单步 run，验证同键仅派发一次与单活名额互斥。 */
import { parentPort, workerData } from 'node:worker_threads'
import { register } from 'tsx/esm/api'

register({ tsconfig: 'tsconfig.base.json' })

const { Context } = await import('@deepseek-ai/cordis')
const { brandString } = await import('@deepseek-ai/dsh-brand')
const { Config, HuaDatabase } = await import('@hua/db')
const { createDocumentsService } = await import('@hua/documents')
const { newChainRunId } = await import('@hua/chains')
const { createPlaybookRunner, PlaybookError } = await import('../src/index.ts')

const { path, scope, step, requestId, ceiling } = workerData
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

parentPort.once('message', () => {
  try {
    const view = runner.run(step, quote.id, requestId)
    parentPort.postMessage({ ok: true, runId: view.id, state: view.state, dispatches })
  } catch (error) {
    parentPort.postMessage({
      ok: false,
      code: error instanceof PlaybookError ? error.code : 'UNKNOWN',
      dispatches,
    })
  } finally {
    void ctx.fiber.dispose()
    database.close()
  }
})

parentPort.postMessage({ ready: true, quoteId: quote.id })
