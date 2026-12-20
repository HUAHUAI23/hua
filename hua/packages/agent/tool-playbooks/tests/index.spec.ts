import { expect, it, vi } from 'vitest'
import { host, method } from './fixture.ts'

it('分页返回方法、集与位置，缺稿时交接只报告阻塞位置', async () => {
  const { invoke, create } = await host()
  const { result, methodId, scriptId, step } = await create()
  expect(result).toMatchObject({ isError: false, meta: { schema: 'hua.playbook.v1', tool: 'playbook_create', scriptId, revision: 1 } })
  const detail = await invoke('read', { view: 'method', id: methodId })
  expect(detail).toMatchObject({ value: { stageCount: 1, items: [{ stepId: 'write' }] } })
  expect(JSON.stringify(detail)).not.toContain('PRIVATE')
  await invoke('publish', method)
  const list = await invoke('read', { view: 'methods', limit: 1 })
  const { next } = JSON.parse(list.content[0]!.type === 'text' ? list.content[0].text : '{}')
  expect(next).toMatchObject({ limit: 1, before: { id: expect.any(String) } })
  expect(await invoke('read', { view: 'methods', ...next })).toMatchObject({ value: { items: [{ id: methodId }] } })
  expect(await invoke('read', { view: 'episodes', id: scriptId, offset: 1 })).toMatchObject({ value: { items: [{ episode: 2 }] } })
  expect(await invoke('read', { view: 'script', id: scriptId })).toMatchObject({ value: { position: step.position, actions: ['estimate'] } })
  expect(await invoke('handoff', { scriptId, episode: 1 })).toMatchObject({ meta: { status: 'blocked', waiting: [step.position] } })
  expect(await invoke('read', { view: 'scripts', limit: 21 })).toMatchObject({ isError: true })
})

it('拒绝伪造作用域、跨画布访问及步骤前向引用，底层错误不泄露正文', async () => {
  const { invoke, service, create, ctx } = await host()
  const { scriptId } = await create()
  expect(await invoke('read', { view: 'scripts', scope: {} })).toMatchObject({ isError: true })
  const bad = structuredClone(method)
  bad.stages[0]!.steps[0]!.context = [{ kind: 'step', ...method.delivery }]
  expect(await invoke('publish', bad)).toMatchObject({ isError: true, error: { info: { code: 'HUA_PLY_INVALID_METHOD' } } })
  vi.spyOn(service, 'list').mockImplementationOnce(() => { throw new Error('PRIVATE-DB-PATH') })
  const failure = await invoke('read', { view: 'scripts' })
  expect(failure.isError).toBe(true)
  expect(JSON.stringify(failure)).not.toContain('PRIVATE')
  vi.spyOn(ctx.canvas, 'canvasForSession').mockReturnValue(ctx.canvas.create({ title: '其他' }).id)
  expect(await invoke('read', { view: 'script', id: scriptId })).toMatchObject({ isError: true })
})
