/** 精简包与默认包共用的评测输入、协议正反例和评分边界。 */
import { expect, it } from 'vitest'
import { prepare } from '../../../../evals/prompts/inputs.ts'
import { samples } from '../../../../evals/prompts/samples.ts'
import { scoreAssets, scoreStoryboard } from '../../../../evals/prompts/score.ts'

it('七链双语保留协议，每份剧本只改变系统提示的可编辑段', () => {
  const { pairs, calls } = prepare()
  expect(pairs).toHaveLength(14)
  expect(calls).toHaveLength(24)
  for (const sample of samples) {
    for (const chain of ['assets.extract', 'writing.storyboard']) {
      const pair = calls.filter(call => call.sample === sample && call.chain === chain)
      expect(pair.map(call => call.version)).toEqual(['old', 'compact'])
      expect(pair[0]!.user).toBe(pair[1]!.user)
      expect(JSON.parse(pair[0]!.user)).toMatchObject({ script: sample.script, assets: '' })
    }
  }
})

it('同类别名拆分记重复，跨类同名不合并，缺失造型另计', () => {
  const asset = (name: string, ref: string, assetType = 'character') =>
    ({ name, ref, assetType, description: name, evidence: name })
  const sample = samples.find(item => item.id === 'alias')!
  const first = asset('林青', 'lin')
  const score = (assets: object[]) => scoreAssets(sample, JSON.stringify({ assets }))
  expect(score([first, asset('小青', 'qing')])).toMatchObject({
    protocol: true, metrics: { duplicates: 1, missing: ['scene/钟表铺', 'prop/怀表'] },
  })
  expect(score([first, first])).toMatchObject({ protocol: false, metrics: { duplicates: 1 } })
  expect(scoreAssets(sample, 'null')).toMatchObject({ protocol: false, metrics: null })
  const namesake = samples.find(item => item.id === 'namesake')!
  expect(scoreAssets(namesake, JSON.stringify({ assets: [asset('白塔', 'a'), asset('白塔', 'b', 'scene')] })))
    .toMatchObject({ protocol: true, metrics: { duplicates: 0, missing: ['prop/铜钥匙|钥匙'] } })
  const looks = samples.find(item => item.looks)!
  const states = [{ key: 'stage', title: '红戏服' }]
  expect(scoreAssets(looks, JSON.stringify({ assets: [{ ...asset('沈禾', 'he'), states }] })).metrics?.missingLooks)
    .toEqual([looks.looks!.markers[1]])
})

it('分镜只计正文命中，非法时长不报告覆盖率', () => {
  const sample = samples.find(item => item.id === 'alias')!
  const shot = '#shot 1 [sh_test] - 倒转\nduration: 5s\n---\n【构图1｜0–5秒｜近景】林青把表贴在耳边。'
  expect(scoreStoryboard(sample, shot)).toMatchObject({ protocol: true, metrics: { covered: 1, total: 2 } })
  expect(scoreStoryboard(sample, shot.replace('5s', '0s'))).toMatchObject({ protocol: false, metrics: null })
})
