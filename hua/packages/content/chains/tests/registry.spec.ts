/** Host 注册表供 fake 和后续 provider 共用。 */
import {
  assetsExtractChain, chainDefinitions, ChainRegistry, localChains, reviewChain, screenplayChain,
  shotsCompileChain, storyboardChain, styleChain, watchChain, type ChainModule,
} from '@hua/chains'
import { promptChainKeys } from '@hua/prompt-packs'
import { expect, it } from 'vitest'

function modules(): ChainModule[] {
  return chainDefinitions.map(({ key }) => ({
    key,
    protocols: {
      en: { system: key, output: 'result' },
      'zh-Hans': { system: key, output: '结果' },
    },
    execute: async () => { throw new Error('目录读取不能执行链') },
  }))
}

it('按注册顺序列出七个入口，派发使用同一模块的执行器和指定语言协议', () => {
  const entries = modules().reverse()
  const registry = new ChainRegistry(entries)
  const list = registry.list()
  expect(list.map(item => item.promptKey)).toEqual([...promptChainKeys].reverse())
  expect(list.map(item => item.key)).toEqual(entries.map(entry => entry.key))
  for (const entry of entries) {
    const resolved = registry.resolve(entry.key, 'zh-Hans')
    expect(resolved.execute).toBe(entry.execute)
    expect(resolved.protocols).toEqual({ system: entry.key, output: '结果' })
  }
  expect(list[0]).not.toHaveProperty('protocols')
  expect(list[0]).not.toHaveProperty('execute')
})

it('拒绝漏键、重键和漏装执行器', () => {
  const [first, ...others] = modules()
  if (!first) throw new Error('缺少首个模块')
  expect(() => new ChainRegistry(others)).toThrow('HUA_CHAIN_INVALID_INPUT')
  expect(() => new ChainRegistry([first, first, ...others])).toThrow('HUA_CHAIN_INVALID_INPUT')
  Reflect.deleteProperty(first, 'execute')
  expect(() => new ChainRegistry([first, ...others])).toThrow('HUA_CHAIN_INVALID_INPUT')
})

it('拒绝缺失的语言、空白系统协议和空白输出协议', () => {
  const [first, ...others] = modules()
  if (!first) throw new Error('缺少首个模块')
  for (const field of ['system', 'output']) {
    const en = { ...first.protocols.en, [field]: ' ' }
    const invalid = { ...first, protocols: { ...first.protocols, en } }
    expect(() => new ChainRegistry([invalid, ...others])).toThrow('HUA_CHAIN_PACK_INVALID')
  }
  Reflect.deleteProperty(first.protocols, 'zh-Hans')
  expect(() => new ChainRegistry([first, ...others])).toThrow('HUA_CHAIN_PACK_INVALID')
})

it('目录保留不可用的链，派发报告同一原因', () => {
  const entries = modules().map(entry => entry.key === 'watch'
    ? { ...entry, unavailableReason: 'HUA_CHAIN_MEDIA_UNAVAILABLE' as const }
    : entry)
  const registry = new ChainRegistry(entries)
  expect(registry.list().at(-1)).toMatchObject({ key: 'watch', available: false, reason: 'HUA_CHAIN_MEDIA_UNAVAILABLE' })
  expect(() => registry.resolve('watch', 'en')).toThrow('HUA_CHAIN_MEDIA_UNAVAILABLE')
})

it('真实目录按七链顺序绑定两种语言与对应的本地实现', () => {
  const entries = [screenplayChain, styleChain, assetsExtractChain, storyboardChain, shotsCompileChain, reviewChain, watchChain]
  expect(localChains.list()).toEqual(chainDefinitions.map(definition => ({ ...definition, available: true })))
  for (const entry of entries) {
    for (const locale of ['zh-Hans', 'en'] as const) {
      expect(localChains.resolve(entry.key, locale)).toEqual({ execute: entry.execute, protocols: entry.protocols[locale] })
    }
  }
})
