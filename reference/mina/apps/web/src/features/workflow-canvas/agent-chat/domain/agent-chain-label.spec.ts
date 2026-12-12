import { describe, expect, test } from 'bun:test'
import { baseMessages, bindMessages } from '../../../../lib/i18n-messages'
import { agentChainTitle, assetOperationLabel } from './agent-chain-label'

const m = bindMessages('zh-Hans')
const route = (operation: string) => [{ stepId: 'assets.intent.route', data: { operation, chainKey: 'assets.extract' } }]

describe('asset operation label', () => {
  test('names what one assets conversation actually did for each message', () => {
    expect(assetOperationLabel(m, route('revise'))).toBe('修改资产')
    expect(assetOperationLabel(m, route('extract'))).toBe('抽取资产')
    expect(assetOperationLabel(m, route('audit'))).toBe('资产盘点')
    expect(assetOperationLabel(m, route('plan_images'))).toBe('规划参考图')
  })

  test('says nothing for other chains or an unknown operation', () => {
    expect(assetOperationLabel(m, [{ stepId: 'storyboard.intent.route', data: { operation: 'plan_videos' } }])).toBeUndefined()
    expect(assetOperationLabel(m, route('something_new'))).toBeUndefined()
    expect(assetOperationLabel(m, undefined)).toBeUndefined()
  })
})

test('agent chain titles distinguish asset curation from script extraction', () => {
  expect(agentChainTitle(baseMessages, 'assets.curation')).toBe('Asset curation')
  expect(agentChainTitle(baseMessages, 'assets.extract')).toBe('Script asset extraction')
})

test('unknown chain keys remain diagnosable', () => {
  expect(agentChainTitle(baseMessages, 'custom.chain')).toBe('custom.chain')
})
