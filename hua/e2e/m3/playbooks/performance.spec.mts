/** PLY §9，先预热再连续采样。采纳只计 CHN 返回回执至 PLY 提交通知。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { newCanvasId, uuidv7 } from '@hua/ids'
import type { MethodDefinition, RequestId, StageId, StepId } from '@hua/playbooks'
import { expect, it, vi } from 'vitest'
import { studio } from './host.mts'

const stageId = brandString<StageId>('writing')
const steps = ['提纲', '节拍', '场景', '初稿', '定稿'].map((title, index) => ({
  id: brandString<StepId>('step-' + index), title, instruction: '根据原文写' + title,
  scope: 'episode' as const, context: [{ kind: 'source' as const }],
}))
const method: MethodDefinition = {
  name: '五步分集', formatVersion: 1, language: 'zh-Hans', delivery: { stageId, stepId: steps[4]!.id },
  stages: [{ id: stageId, title: '写作', episodic: { batchSize: 5, resumeStep: steps[0]!.id, continuity: 0 }, steps }],
}

function p95(samples: number[]) {
  expect(samples).toHaveLength(100)
  return samples.sort((a, b) => a - b)[94]!
}

it('100 集 × 5 步 × 5 版，测量首屏、阶段摘要、采纳事务', async () => {
  const scope = { kind: 'canvas', id: newCanvasId() } as const
  const commits: number[] = []
  let receipt = 0
  const { create, database, documents, runner, playbooks } = studio(scope, () => commits.push(performance.now() - receipt))
  const apply = playbooks.apply.bind(playbooks)
  vi.spyOn(playbooks, 'apply').mockImplementation((...args) => {
    const result = apply(...args)
    receipt = performance.now()
    return result
  })
  const work = create(method, 100)
  const scriptId = work.id
  for (let i = 1; i < 20; i++) {
    runner.create(scope, { title: '新作' + i, methodId: work.methodId, source: work.source, episodes: work.episodes })
  }
  const basisRefs = [work.source]
  const inputs = JSON.stringify([{ ...work.source, position: null }])
  for (const { episode } of work.episodes) {
    for (const step of steps) {
      const doc = documents.create(scope, { kind: 'script', author: 'agent', title: step.title, content: '稿1', basisRefs })
      let parent: string | null = null
      for (let seq = 1; seq <= 5; seq++) {
        if (seq > 1) documents.save(doc.id, '稿' + seq, { author: 'agent', expectedVersion: seq - 1, basisRefs })
        const id = uuidv7()
        database.transaction(db => db.writeSyncable('script_checkpoints', {
          id, script_id: scriptId, stage_id: stageId, step_id: step.id, episode_no: episode,
          seq, parent_id: parent, document_id: doc.id, version: seq, inputs_json: inputs, author: 'agent',
        }))
        parent = id
      }
    }
  }
  database.transaction(db => db.writeSyncable('scripts', { id: scriptId, revision: 2501 }))
  const list = () => runner.list(scope, { limit: 20 })
  const focus = { stageId, stepId: method.delivery.stepId, episode: 100 }
  const read = () => runner.read(scriptId, focus)
  expect(list().items).toHaveLength(20)
  expect(read().checkpoints).toHaveLength(5)
  function measure(operation: () => void) {
    return p95(Array.from({ length: 100 }, () => {
      const start = performance.now()
      operation()
      return performance.now() - start
    }))
  }
  const library = measure(list)
  const episode = measure(read)
  let expectedRevision = 2501
  for (let i = 0; i <= 100; i++) {
    const step = { ...focus, episode: i || 100, scriptId, expectedRevision }
    const run = runner.run(step, runner.estimate(step).id, brandString<RequestId>(uuidv7()))
    await vi.waitFor(() => expect(runner.reconcile(run.id).state).toBe('awaiting_checkpoint'), { interval: 1 })
    const view = runner.decide(step, run.id, 'adopt')
    expect(view.revision).toBe(++expectedRevision)
  }
  const adoption = p95(commits.slice(1))
  console.info('PLY p95 (ms)', { library, episode, adoption })
  expect.soft(library).toBeLessThanOrEqual(50)
  expect.soft(episode).toBeLessThanOrEqual(100)
  expect.soft(adoption).toBeLessThanOrEqual(50)
}, 240_000)
