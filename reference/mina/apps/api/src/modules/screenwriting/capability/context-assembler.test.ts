import { expect,test } from 'bun:test'

import { resolveScriptPlaybook } from './playbook-resolution'
import {
assembleScriptStepContext,
scriptPromptSections,
scriptUserMessage,
serializeScriptStepText,
serializeStableScriptContext,
serializeVolatileScriptContext,
} from './context-assembler'
import { ScriptModuleRegistry } from './module-registry'
import { mandatoryOutputLanguageProtocol } from '../../../lib/ai/output-language'

for (const locale of ['zh-Hans', 'en'] as const) {
  for (const stage of [1, 2, 3, 4]) {
    test(`stage ${stage}: persisted ${locale} output locale wins over method language`, () => {
      const opposite = locale === 'en' ? 'zh-Hans' : 'en'
      const resolved = new ScriptModuleRegistry().resolveStep(resolveScriptPlaybook(opposite), stage, 1)
      const system = serializeStableScriptContext(assembleScriptStepContext({
        modules: resolved.manifests,
        outputLocale: locale,
        outputs: [{ docType: 'draft', sectionId: 'sec_body' }],
        stage: resolved.stage,
        step: resolved.step,
        upstream: 'Source materials must not select the output language.',
      }))
      expect(system.endsWith(mandatoryOutputLanguageProtocol(locale))).toBe(true)
      expect(system).not.toContain(mandatoryOutputLanguageProtocol(opposite))
    })
  }
}

test('S4 stable context is byte-identical across episode cursors', () => {
  const playbook = resolveScriptPlaybook('zh-Hans')
  const resolved = new ScriptModuleRegistry().resolveStep(playbook, 4, 4)
  const stable = (upstream: string) => serializeStableScriptContext(assembleScriptStepContext({
    modules: resolved.manifests,
    outputs: [{ docType: 'episode_screenplay', sectionId: 'sec_screenplay' }],
    stage: resolved.stage,
    step: resolved.step,
    upstream,
  }))
  expect(stable('\u7b2c2\u96c6\u7ec6\u7eb2')).toBe(stable('\u7b2c20\u96c6\u7ec6\u7eb2'))
})

test('S3 volatile context tells the model the exact current five-episode cursor', () => {
  const playbook = resolveScriptPlaybook('zh-Hans')
  const resolved = new ScriptModuleRegistry().resolveStep(playbook, 3, 1)
  const packet = assembleScriptStepContext({
    cursor: { from: 6, to: 10, totalEpisodes: 40 },
    modules: resolved.manifests,
    outputs: [{ docType: 'episode_plan', sectionId: 'sec_plan' }],
    stage: resolved.stage,
    step: resolved.step,
    upstream: 'outline',
  })
  expect(JSON.parse(serializeVolatileScriptContext(packet)).cursor).toEqual({ from: 6, to: 10, totalEpisodes: 40 })
  expect(JSON.parse(serializeVolatileScriptContext(packet)).outputs).toEqual([{
    docType: 'episode_plan', episodeNumber: null, sectionId: 'sec_plan',
  }])
})

test('S4 mixed outputs distinguish the current episode from global story state', () => {
  const playbook = resolveScriptPlaybook('zh-Hans')
  const resolved = new ScriptModuleRegistry().resolveStep(playbook, 4, 6)
  const packet = assembleScriptStepContext({
    cursor: { from: 2, to: 2, totalEpisodes: 20 },
    modules: resolved.manifests,
    outputs: [
      { docType: 'episode_screenplay', episodeNumber: 2, sectionId: 'sec_screenplay' },
      { docType: 'story_bible', sectionId: 'sec_threads' },
    ],
    stage: resolved.stage,
    step: resolved.step,
    upstream: 'beatsheet',
  })
  expect(JSON.parse(serializeVolatileScriptContext(packet)).outputs).toEqual([
    { docType: 'episode_screenplay', episodeNumber: 2, sectionId: 'sec_screenplay' },
    { docType: 'story_bible', episodeNumber: null, sectionId: 'sec_threads' },
  ])
})

test('the volatile context names the exact sections a step may patch', () => {
  const playbook = resolveScriptPlaybook('zh-Hans')
  const resolved = new ScriptModuleRegistry().resolveStep(playbook, 1, 3)
  const packet = assembleScriptStepContext({
    currentSections: [
      { content: '', docType: 'synopsis_package', documentId: 'doc_a', sectionId: 'sec_protagonist' },
      { content: '', docType: 'story_bible', documentId: 'doc_b', sectionId: 'sec_characters' },
    ],
    modules: resolved.manifests,
    outputs: [
      { docType: 'synopsis_package', sectionId: 'sec_protagonist' },
      { docType: 'story_bible', sectionId: 'sec_characters' },
    ],
    stage: resolved.stage,
    step: resolved.step,
    upstream: 'synopsis',
  })
  expect(JSON.parse(serializeVolatileScriptContext(packet)).outputs).toEqual([
    { docType: 'synopsis_package', episodeNumber: null, sectionId: 'sec_protagonist' },
    { docType: 'story_bible', episodeNumber: null, sectionId: 'sec_characters' },
  ])
  expect(JSON.parse(serializeVolatileScriptContext(packet)).execution).toEqual({
    stage: 1,
    step: 3,
    stepTitle: resolved.step.title,
  })
})

test('declared reads are serialized separately from writable sections', () => {
  const playbook = resolveScriptPlaybook('zh-Hans')
  const resolved = new ScriptModuleRegistry().resolveStep(playbook, 1, 4)
  const packet = assembleScriptStepContext({
    modules: resolved.manifests,
    outputs: [{ docType: 'synopsis_package', sectionId: 'sec_tension' }],
    readSections: [{
      content: '已确认的主角事实',
      docType: 'synopsis_package',
      documentId: 'doc_synopsis',
      sectionId: 'sec_protagonist',
    }],
    stage: resolved.stage,
    step: resolved.step,
    upstream: 'seed',
  })
  expect(JSON.parse(serializeVolatileScriptContext(packet)).readSections).toEqual([{
    content: '已确认的主角事实',
    docType: 'synopsis_package',
    documentId: 'doc_synopsis',
    sectionId: 'sec_protagonist',
  }])
})

test('modules reach the model under their names in the step text, fixed ones before the step and routed ones after it', () => {
  const resolved = new ScriptModuleRegistry().resolveStep(resolveScriptPlaybook('zh-Hans'), 1, 1)
  const fixed = { ...resolved.manifests[0]!, name: '受众画像', key: 'X_module_a1b2c3d4' }
  const routed = { ...resolved.manifests[0]!, name: '换皮言情', key: 'X_module_e5f6a7b8', body: '按需方法正文' }
  const packet = assembleScriptStepContext({ modules: [fixed], dynamicModules: [routed], outputs: [], stage: resolved.stage, step: resolved.step, upstream: '自由稿件' })
  const system = serializeStableScriptContext(packet)
  const step = serializeScriptStepText(packet)
  expect(system).not.toContain('## 受众画像')
  expect(system).not.toContain('# Current step')
  expect(step).toContain('## 受众画像')
  expect(step).toContain('## 换皮言情')
  expect(step).not.toContain('## X_module_a1b2c3d4')
  expect(step.indexOf('## 受众画像')).toBeLessThan(step.indexOf('# Current step'))
  expect(step.indexOf('# Current step')).toBeLessThan(step.indexOf('# Methods loaded for this run'))
  expect(JSON.parse(serializeVolatileScriptContext(packet)).readSections ?? []).toEqual([])
})

test('every step of a stage sends the same system message, whichever modules it uses or a router loads', () => {
  const playbook = resolveScriptPlaybook('zh-Hans')
  const registry = new ScriptModuleRegistry()
  const first = registry.resolveStep(playbook, 2, 1)
  const system = (stepNo: number, routed: { key: string; name: string; body: string }[] = []) => {
    const resolved = registry.resolveStep(playbook, 2, stepNo)
    return serializeStableScriptContext(assembleScriptStepContext({ modules: resolved.manifests, dynamicModules: routed as never,
      outputs: [], stage: resolved.stage, step: resolved.step, upstream: '' }))
  }
  expect(first.stage.steps.length).toBeGreaterThan(1)
  for (const step of first.stage.steps) expect(system(step.no)).toBe(system(1))
  expect(system(1, [{ key: 'X_extra', name: '额外方法', body: '正文' }])).toBe(system(1))
  expect(system(1).endsWith(mandatoryOutputLanguageProtocol('zh-Hans'))).toBe(true)
})

test('the user message reads shared material, then the step, then this call; nothing is dropped', () => {
  const resolved = new ScriptModuleRegistry().resolveStep(resolveScriptPlaybook('zh-Hans'), 1, 2)
  const packet = assembleScriptStepContext({ modules: resolved.manifests, outputs: [], stage: resolved.stage, step: resolved.step, upstream: '原始想法' })
  const stepText = serializeScriptStepText(packet)
  const user = scriptUserMessage({ upstream: '原始想法', readSections: [{ title: '梗概' }] }, stepText, { execution: { stage: 1, step: 2 }, userNotes: '加快节奏' })
  expect(user.indexOf('原始想法')).toBeLessThan(user.indexOf(stepText))
  expect(user.indexOf(stepText)).toBeLessThan(user.indexOf('加快节奏'))
  const sections = scriptPromptSections(packet)
  const systemKinds = sections.filter(section => section.placement === 'system').map(section => section.kind)
  expect(systemKinds).toEqual(['system_protocol', 'output_protocol', ...(packet.stable.stageInstruction ? ['stage_instruction' as const] : []), 'output_language'])
  for (const section of sections.filter(item => item.placement === 'step')) expect(stepText).toContain(section.text)
})

test('earlier requests and creative notes travel with the request, the checkpoint does not', () => {
  const resolved = new ScriptModuleRegistry().resolveStep(resolveScriptPlaybook('zh-Hans'), 1, 2)
  const volatile = JSON.parse(serializeVolatileScriptContext(assembleScriptStepContext({ modules: [], outputs: [], stage: resolved.stage,
    step: resolved.step, upstream: '', userNotes: '加快节奏', priorNotes: ['保留结尾'], creativeNotes: '全剧轻喜剧' })))
  expect(volatile.userNotes).toBe('加快节奏')
  expect(volatile.priorNotes).toEqual(['保留结尾'])
  expect(volatile.creativeNotes).toBe('全剧轻喜剧')
  expect(volatile.execution).toEqual({ stage: 1, step: 2, stepTitle: resolved.step.title })
})
