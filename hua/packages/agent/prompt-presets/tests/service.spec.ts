import { dirname } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { HuaDatabase, openTestDatabase } from '@hua/db'
import { isUuidV7 } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'
import * as plugin from '../src/index.ts'

const input = { name: '大纲', category: '故事', template: '从{{开头}}写到{{结局}}。' }

async function mount(database: HuaDatabase) {
  const ctx = new Context()
  ctx.provide('huaDb', database)
  await ctx.plugin(plugin)
  return ctx
}

async function setup() {
  const env = openTestDatabase()
  const ctx = await mount(env.database)
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    env.cleanup()
  })
  return { ctx, api: ctx.promptPresets, ...env }
}

it('将同类内置和用户模板合并，内置只读且不进入备份队列', async () => {
  const { api, database } = await setup()
  const builtins = api.list('故事')
  const first = builtins[0]!
  expect(api.render(first.id, { 主题: '雨夜' })).toContain('雨夜')
  expect(() => api.update(first.id, input)).toThrow(expect.objectContaining({ code: 'HUA_PROMPT_PRESET_READ_ONLY' }))
  expect(() => { api.delete(first.id) }).toThrow(expect.objectContaining({ code: 'HUA_PROMPT_PRESET_READ_ONLY' }))
  expect(database.read(tx => tx.all('SELECT * FROM cloud_outbox'))).toEqual([])
  const custom = api.create(input)
  expect(isUuidV7(custom.id)).toBe(true)
  expect(api.list(' 故事 ')).toEqual([...builtins, custom])
  expect(api.list('其他')).toEqual([])
  expect(api.list().filter(item => !item.builtin)).toEqual([custom])
  expect(api.render(custom.id, { 开头: '冬', 结局: '春' })).toBe('从冬写到春。')
})

it('部分更新保留其他字段，删除留墓碑，后续写入不能恢复已删除预设', async () => {
  const { api, database } = await setup()
  const { id } = api.create(input)
  const updated = api.update(id, { category: '自定义', template: '关于{{主题}}' })
  expect(updated).toMatchObject({ name: '大纲', variables: ['主题'] })
  expect(api.list('自定义')).toEqual([updated])
  expect(api.list('故事').every(item => item.builtin)).toBe(true)
  expect(api.get(id)).toEqual(updated)
  api.delete(id)
  expect(api.list('自定义')).toEqual([])
  for (const action of [() => api.get(id), () => api.update(id, input), () => { api.delete(id) }, () => api.render(id, {})]) {
    expect(action).toThrow(expect.objectContaining({ code: 'HUA_PROMPT_PRESET_NOT_FOUND' }))
  }
  const row = database.read(tx => tx.get('SELECT * FROM prompt_presets WHERE id = ?', [id]))
  expect(row?.deleted_at).toBeTypeOf('number')
  expect(row).toMatchObject({ rev: 3, origin_device_id: database.deviceId })
  expect(database.read(tx => tx.all('SELECT rev, op FROM cloud_outbox WHERE entity_type = ? AND entity_id = ? ORDER BY rev', ['prompt_preset', id]))).toEqual([
    { rev: 1, op: 'upsert' }, { rev: 2, op: 'upsert' }, { rev: 3, op: 'delete' },
  ])
})

it('部分更新时显式传入 undefined 的字段保留原值', async () => {
  const { api } = await setup()
  const item = api.create(input)
  const updated = api.update(item.id, { name: undefined, category: '新分类', template: undefined })
  expect(updated).toEqual({ ...item, category: '新分类' })
  expect(api.get(item.id)).toEqual(updated)
})

it('无效字段、空补丁和非法模板不改变数据库与备份队列', async () => {
  const { api, database } = await setup()
  const item = api.create(input)
  const invalid = { ...input, builtin: true }
  for (const action of [
    () => api.list(' '), () => api.create(invalid), () => api.create({ ...input, name: 'a\0b' }), () => api.create({ ...input, name: ' ' }),
    () => api.create({ ...input, template: '\n' }), () => api.create({ ...input, category: 'a'.repeat(65) }),
    () => api.update(item.id, {}), () => api.update(item.id, { category: undefined }),
    () => api.update(item.id, { template: '{{' }),
    () => api.render(item.id, { 开头: '冬' }),
  ]) {
    expect(action).toThrow(expect.objectContaining({ code: 'HUA_PROMPT_PRESET_INVALID' }))
  }
  expect(api.get(item.id)).toEqual(item)
  expect(database.read(tx => tx.all('SELECT rev FROM cloud_outbox'))).toEqual([{ rev: 1 }])
})

it('卸载后可重新注册迁移，重开数据库保留用户预设', async () => {
  const { api, ctx, database, path } = await setup()
  const item = api.create(input)
  await ctx.fiber.dispose()
  const again = await mount(database)
  await again.fiber.dispose()
  database.close()
  const reopened = HuaDatabase.open({
    path, backupDirectory: dirname(path), backupRetention: 7, busyTimeoutMs: 5000, backupCheckIntervalMs: 60000,
  })
  const host = await mount(reopened)
  try {
    expect(host.promptPresets.get(item.id)).toEqual(item)
  } finally {
    await host.fiber.dispose()
    reopened.close()
  }
})

it('同一服务暴露六个 Typert 端点', async () => {
  const { api } = await setup()
  expect(remoteMethods(api).map(marker => marker.method).sort()).toEqual(['create', 'delete', 'get', 'list', 'render', 'update'])
})

it('备份队列写入失败时回滚更新', async () => {
  const { api, database } = await setup()
  const item = api.create(input)
  database.transaction(tx => {
    tx.exec(`
      CREATE TRIGGER reject_preset_backup BEFORE INSERT ON cloud_outbox
      WHEN NEW.entity_type = 'prompt_preset' BEGIN SELECT RAISE(ABORT, 'outbox unavailable'); END
    `)
  })
  expect(() => api.update(item.id, { name: '未写入' })).toThrow()
  expect(api.get(item.id)).toEqual(item)
})
