import { describe, expect, test } from 'bun:test'
import type { ScriptPlaybookModule } from '@mina/contracts/modules/screenwriting'

import { routedModulesFor, routerMaterial, routerUserMessage, routingDecisions, routingFingerprint, type ScriptRouterRequest } from './module-router'

const module = (key: string, name: string, activateWhen: string[] = ['作者选择了这个方向']): ScriptPlaybookModule => ({
  key, name, activateWhen, stage: 1, locale: 'zh-Hans', params: {}, body: `${name}正文`, isEnabled: true, completeness: 'complete', version: 1, source: 'custom',
})

describe('router material', () => {
  test('sends every piece whole, however long', () => {
    const material = routerMaterial([{ title: '大纲', source: 'stage 2', text: 'x'.repeat(30_000) }, { title: '细纲', source: 'stage 3', text: 'y'.repeat(10_000) }])
    expect(material.shared.map(piece => piece.text.length)).toEqual([30_000, 10_000])
    expect(material.shared.some(piece => 'excerpted' in piece)).toBe(false)
  })

  test('keeps episode material apart so each episode is judged on its own text', () => {
    const material = routerMaterial([
      { title: '大纲', source: 'stage 2', text: '共享' },
      { title: '细纲', source: 'stage 3', text: '第三集', episodeNumber: 3 },
      { title: '细纲', source: 'stage 3', text: '第四集', episodeNumber: 4 },
      { title: '空稿', source: 'current_draft', text: '   ', episodeNumber: 4 },
    ])
    expect(material.shared.map(piece => piece.text)).toEqual(['共享'])
    expect(material.episodes).toEqual([
      { episodeNumber: 3, material: [{ title: '细纲', source: 'stage 3', text: '第三集' }] },
      { episodeNumber: 4, material: [{ title: '细纲', source: 'stage 3', text: '第四集' }] },
    ])
  })
})

describe('routing decisions', () => {
  const request: ScriptRouterRequest = {
    candidates: [module('X_a', '换皮言情'), module('X_b', '换肉世情')],
    step: { title: '意图分析', instruction: '最终决定使用哪一个' },
    userNotes: '走换皮路线', material: routerMaterial([]), episodes: [],
  }

  test('the router reads names and conditions, never module instructions', () => {
    const message = JSON.parse(routerUserMessage(request))
    expect(message.candidates).toEqual([
      { key: 'X_a', name: '换皮言情', conditions: ['作者选择了这个方向'] },
      { key: 'X_b', name: '换肉世情', conditions: ['作者选择了这个方向'] },
    ])
    expect(JSON.stringify(message)).not.toContain('正文')
  })

  test('one verdict per candidate; unknown keys are dropped and a missing verdict does not load', () => {
    const decisions = routingDecisions(request, { decisions: [
      { key: 'X_a', activate: true, reason: '作者明确选择换皮' },
      { key: 'M99', activate: true, reason: '不在候选里' },
    ] })
    expect(decisions).toEqual([
      { key: 'X_a', name: '换皮言情', activate: true, reason: '作者明确选择换皮' },
      { key: 'X_b', name: '换肉世情', activate: false, reason: '' },
    ])
  })

  test('a failed router loads nothing', () => {
    expect(routingDecisions(request, undefined).every(decision => !decision.activate)).toBe(true)
  })

  test('episode batches get a verdict per episode and each call loads only its own', () => {
    const batch = { ...request, episodes: [3, 4] }
    const decisions = routingDecisions(batch, { decisions: [
      { key: 'X_a', episodeNumber: 3, activate: true, reason: '第三集是言情线' },
      { key: 'X_a', episodeNumber: 4, activate: false, reason: '第四集转入世情' },
      { key: 'X_b', episodeNumber: 4, activate: true, reason: '第四集转入世情' },
    ] })
    expect(decisions).toHaveLength(4)
    const modules = batch.candidates as ScriptPlaybookModule[]
    expect(routedModulesFor(decisions, modules, 3).map(item => item.key)).toEqual(['X_a'])
    expect(routedModulesFor(decisions, modules, 4).map(item => item.key)).toEqual(['X_b'])
  })

  test('identical material gives an identical fingerprint; a new request changes it', () => {
    expect(routingFingerprint(request)).toBe(routingFingerprint({ ...request }))
    expect(routingFingerprint(request)).not.toBe(routingFingerprint({ ...request, userNotes: '走换肉路线' }))
  })
})
