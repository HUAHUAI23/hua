import { expect, it } from 'vitest'
import { exportMethod } from '../src/types.ts'
import { previewMethodImport } from '../src/transfer.ts'

const step = { no: 1, title: '正文', modules: ['guide'], checkpoint: 'required' }
const stage = {
  stage: 3, title: '写作', locale: 'zh-Hans', instruction: '成稿', deliverable: [{ title: '全文' }],
  steps: [{ ...step, id: 'first' }], episodic: { batchSize: 1, continuity: 2 },
}
const pack = {
  format: 'mina.script-playbook.v4', name: '潮汐', description: '海边的故事',
  modules: [{ key: 'guide', name: '写作指导', body: '简洁', isEnabled: false }],
  stages: [stage, {
    ...stage, stage: 7, episodic: { ...stage.episodic, follows: 3 },
    steps: [{
      ...step, modules: [], mayActivate: ['guide'], checkpoint: 'auto_if_ready',
      context: { includeInitialInput: false, sources: [{ kind: 'stage_final', stage: 3 }, { kind: 'stage_final', stage: 7 }] },
    }],
  }],
}

it('按 mina 的阶段顺序、稳定步骤、分集关联和按需模块转换，导出不带发布信息', () => {
  const method = previewMethodImport(JSON.stringify(pack))
  expect(method).toMatchObject({
    name: '潮汐', description: pack.description, modules: [{ key: 'guide', isEnabled: false, body: '简洁' }],
    delivery: { stageId: 'stage_7', stepId: 'step_7_1' },
    stages: [
      { steps: [{ id: 'first', instruction: '正文', modules: ['guide'] }] },
      { episodic: { follows: 'stage_3' }, steps: [{
        mayActivate: ['guide'], checkpoint: 'auto_if_ready',
        context: [{ kind: 'follows_delivery', stageId: 'stage_3' }, { kind: 'continuity', count: 2 }],
      }] },
    ],
  })
  const snapshot = { ...method, scope: 'private', id: 'local' }
  const file = exportMethod(snapshot)
  expect(file).not.toContain('private')
  expect(previewMethodImport(file)).toEqual(method)
})

it('步骤按稳定标识引用，显式空参考不自动带入前序内容', () => {
  const steps = [
    { ...step, id: 'first', context: { sources: [] } },
    { ...step, no: 2, context: { sources: [{ kind: 'step_final', stage: 3, step: 9, stepId: 'first' }] } },
  ]
  const method = previewMethodImport(JSON.stringify({ ...pack, stages: [{ ...stage, steps }] }))
  expect(method.stages[0]?.steps.map(s => s.context)).toEqual([
    [{ kind: 'source' }], [{ kind: 'source' }, { kind: 'step', stageId: 'stage_3', stepId: 'first' }],
  ])
})

it.each(['{', JSON.stringify({ ...pack, format: 'mina.script-playbook.v3' }), JSON.stringify({ ...pack, modules: [] }),
  JSON.stringify({ ...pack, stages: [stage, stage] }), JSON.stringify({ ...pack, stages: [] }),
])('预览拒绝未知格式、缺失模块和无效阶段 %#', file => {
  expect(() => previewMethodImport(file)).toThrow(expect.objectContaining({ code: 'HUA_PLY_INVALID_METHOD' }))
})

it('默认参考保留此前阶段末步和本阶段前序步骤，不重复携带前一阶段的中间稿', () => {
  const first = { ...stage, steps: [step, { ...step, no: 2 }] }
  const next = { ...stage, stage: 5, episodic: { ...stage.episodic, follows: 3 }, steps: [step, { ...step, no: 2 }] }
  const method = previewMethodImport(JSON.stringify({ ...pack, stages: [first, next] }))
  expect(method.stages[1]?.steps[1]?.context).toEqual([
    { kind: 'source' }, { kind: 'follows_delivery', stageId: 'stage_3' },
    { kind: 'step', stageId: 'stage_5', stepId: 'step_5_1' }, { kind: 'continuity', count: 2 },
  ])
})

it('步骤模型只保留提供方和模型标识，拒绝附带凭据的导入', () => {
  const original = previewMethodImport(JSON.stringify(pack))
  const withModel = (model: { provider: string, model: string }) => exportMethod({
    ...original, stages: original.stages.map(stage => ({ ...stage, steps: stage.steps.map(step => ({ ...step, model })) })),
  })
  const model = { provider: 'local', model: 'org/writer' }
  expect(previewMethodImport(withModel(model)).stages[0]?.steps[0]?.model).toEqual(model)
  const unsafe = { ...model, secretRef: 'private' }
  expect(() => previewMethodImport(withModel(unsafe))).toThrow('HUA_PLY_INVALID_METHOD')
})
