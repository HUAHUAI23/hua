import { writingRules } from '@hua/chains/types'
import { defaultMethod, previewSections, previewStep } from '@hua/playbooks/types'
import { expect, it } from 'vitest'

it.each(['zh-Hans', 'en'] as const)('%s 方法按区预览与发送相同的规则，只有末步整合阶段成果', language => {
  const method = defaultMethod(language)
  const stage = method.stages[0]!
  for (const step of [stage.steps[0]!, stage.steps.at(-1)!]) {
    const sections = previewSections(method, stage, step)
    expect(sections.find(section => section.kind === 'inputs')?.body.split('\n')).toContain(language === 'en' ? 'Creative notes, if supplied' : '创作备注（如有）')
    const rules = writingRules(language, { title: step.title, isLast: step === stage.steps.at(-1) })
    expect(sections.slice(0, 4)).toEqual((['system', 'output', 'language', 'constraint'] as const).map(kind => ({ kind, body: rules[kind] })))
    const text = previewStep(method, stage, step)
    for (const { body } of sections) expect(text).toContain(body)
  }
})

it('两种语言的规则逐条对应，且只引用实际发送的字段', () => {
  const sent = new Set(['work.title', 'work.episodeCount', 'source', 'references', 'stageNumber', 'stageInstruction', 'episode', 'result',
    'instruction', 'modules', 'activatedModules', 'currentText', 'authorEdits', 'previousRequests', 'creativeNotes', 'authorRequest'])
  const step = { title: '步骤', isLast: true }
  const zh = writingRules('zh-Hans', step)
  const en = writingRules('en', step)
  for (const part of ['system', 'output', 'language', 'constraint'] as const) {
    const fields = [zh, en].map(rules => rules[part].split('\n').map(line => new Set([...line.matchAll(/`([^`]+)`/g)].map(match => match[1]!))))
    expect(fields[0]).toEqual(fields[1])
    for (const field of fields[0]!.flatMap(line => [...line])) expect(sent).toContain(field)
  }
})

it('格式版本 1 的方法沿用提示词包，不展示未发送的规则', () => {
  const { modules: _modules, ...method } = defaultMethod('zh-Hans')
  const stage = method.stages[0]!
  const step = { ...stage.steps[0]!, modules: [], mayActivate: [] }
  const [first, ...rest] = previewSections({ ...method, formatVersion: 1 }, stage, step)
  expect(first).toEqual({ kind: 'system', body: '写作规则跟随当前提示词包' })
  expect(rest.map(item => item.kind)).not.toContain('constraint')
})
