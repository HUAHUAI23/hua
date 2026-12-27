/** 通过真实工具分发核对提示词包的单次确认与版本检查。 */
import { chainDefinitions, localChains } from '@hua/chains'
import * as packs from '@hua/prompt-packs'
import { expect, it, vi } from 'vitest'
import { createChainToolHost } from './fixture.ts'

const location = { chain: 'writing.storyboard', locale: 'zh-Hans' } as const
const original = { name: '光线', content: '冷光' }

async function setup(bound = true) {
  const { ctx, openAgent, invoke } = await createChainToolHost()
  ctx.provide('promptProtocols', (chain, locale) => {
    const def = chainDefinitions.find(item => item.promptKey === chain)
    return def && localChains.resolve(def.key, locale).protocols
  })
  await ctx.plugin(packs)
  const agent = await openAgent('prompts')
  const canvas = ctx.canvas.create({ title: '分镜' })
  if (bound) ctx.canvas.bindSession(canvas.id, agent.session.id)
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  return {
    ctx, agent, service: ctx.promptPacks, approval,
    run: (name: string, args: object = {}) => invoke(agent, name, args),
  }
}

it('读取本机提示词包不创建画布', async () => {
  const { ctx, agent, run } = await setup(false)
  expect(await run('prompt_pack_list')).toMatchObject({ isError: false, value: { status: 'ok' } })
  expect(ctx.canvasSelection.current(ctx.canvas, agent.session)).toBeUndefined()
})

it('列出、复制、预览、切换和导出导入均通过工具获得可用的包 ID', async () => {
  const { service, run, approval } = await setup()
  expect(await run('prompt_pack_list')).toMatchObject({
    isError: false, value: { activeRev: 1, packages: [{ id: 'builtin', active: true }] },
  })
  expect(await run('prompt_pack_read', { ...location, id: 'builtin' })).toMatchObject({ isError: false })
  const preview = await run('prompt_pack_preview', { ...location, id: 'builtin' })
  expect(preview).toHaveProperty('value.system', expect.stringContaining('系统协议'))
  expect(preview).toHaveProperty('value.output', expect.stringContaining('输出协议'))
  expect(approval).not.toHaveBeenCalled()
  expect(await run('prompt_pack_copy', { id: 'builtin', expectedRev: 0, name: '个人包' })).toMatchObject({ isError: false })
  const copy = service.catalog().packages[1]!
  expect(await run('prompt_pack_activate', { id: copy.id, expectedRev: copy.rev, activeRev: 1 }))
    .toMatchObject({ value: { pack: { id: copy.id, active: true } } })
  expect(await run('prompt_pack_delete', { id: copy.id, expectedRev: copy.rev })).toMatchObject({ isError: true })
  const data = service.exportPackage(copy.id)
  expect(await run('prompt_pack_export', { id: copy.id })).toMatchObject({ value: { data } })
  expect(await run('prompt_pack_import', { data })).toMatchObject({ value: { pack: { active: false } } })
  const imported = service.catalog().packages[2]!
  expect(await run('prompt_pack_rename', { id: imported.id, expectedRev: imported.rev, name: '临时' }))
    .toMatchObject({ value: { pack: { name: '临时' } } })
  expect(await run('prompt_pack_delete', { id: imported.id, expectedRev: imported.rev + 1 }))
    .toMatchObject({ value: { status: 'deleted', id: imported.id } })
  expect(service.catalog().packages).toHaveLength(2)
})

it('改动前展示原文与新文，拒绝不落库，批准只写入展示的版本', async () => {
  const { service, run, approval } = await setup()
  expect(await run('prompt_pack_create', { name: '夜戏' })).toMatchObject({ isError: false })
  const { id } = service.catalog().packages[1]!
  const input = { id, ...location }
  const read = () => service.readPackage(id, location.chain, location.locale)
  expect(await run('prompt_module_add', { ...input, ...original, expectedRev: 1 })).toMatchObject({ isError: false })
  const key = read().modules[0]!.key
  const change = { ...input, key, expectedRev: 2, content: '暖光', isEnabled: false }
  approval.mockResolvedValueOnce('rejected')
  expect(await run('prompt_module_edit', change)).toMatchObject({ isError: true })
  expect(approval.mock.lastCall?.[0].reason).toMatch(/− 光线（启用）\n冷光\n\+ 光线（停用）\n暖光/)
  expect(read().modules[0]?.content).toBe('冷光')
  approval.mockImplementationOnce(async () => {
    service.replaceModules(id, location.chain, location.locale, [{ ...original, key, content: '柔光', isEnabled: true }], 2)
    return 'allowed-once'
  })
  expect(await run('prompt_module_edit', change)).toMatchObject({
    value: { status: 'conflict', current: [{ content: '柔光' }], draft: [{ content: '暖光' }] },
  })
  expect(read().modules[0]?.content).toBe('柔光')
  expect(await run('prompt_module_edit', { ...change, expectedRev: 3 })).toMatchObject({ isError: false })
  expect(read().modules[0]).toMatchObject({ content: '暖光', isEnabled: false })
  await run('prompt_module_add', { ...input, expectedRev: 4, name: '背景', content: '雨夜' })
  expect(await run('prompt_module_move', { ...input, expectedRev: 5, key, position: 2 })).toMatchObject({ isError: false })
  expect(read().modules[1]?.key).toBe(key)
  expect(await run('prompt_module_delete', { ...input, expectedRev: 6, key })).toMatchObject({ isError: false })
  expect(read().modules).toMatchObject([{ content: '雨夜' }])
})
