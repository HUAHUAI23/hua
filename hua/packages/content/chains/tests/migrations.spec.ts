/** 在同一 hua.db 重放三个插件的迁移，核对备份范围与事务。 */
import { Context } from '@deepseek-ai/cordis'
import * as chains from '@hua/chains'
import { Config, HuaDatabase, openTestDatabase, type HuaDb } from '@hua/db'
import { newProjectId } from '@hua/ids'
import * as prompts from '@hua/prompt-packs'
import * as styles from '@hua/style-profiles'
import { expect, it, onTestFinished } from 'vitest'

async function install(database: HuaDb) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  await ctx.plugin(chains)
  await ctx.plugin(prompts)
  await ctx.plugin(styles)
  return ctx
}

it('重启重放迁移，重置覆盖保留个人包模块，备份只包含提示词和风格', async () => {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = await install(database)
  const key = ['writing.screenplay', 'en', 'continuity'] as const
  const initial = ctx.promptPacks.list(key[0], key[1]).find(item => item.key === key[2])!
  const saved = ctx.promptPacks.save(...key, { content: 'Keep', isEnabled: true }, initial)
  const scope = { kind: 'project', id: newProjectId() } as const
  const profile = ctx.styleProfiles.save(scope, { summary: '夜景', image: { prompt: '暗' }, video: { prompt: '慢' } }, null)
  ctx.promptPacks.reset(...key, saved)
  database.close()

  const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
  onTestFinished(() => { reopened.close() })
  const restored = await install(reopened)
  expect(restored.styleProfiles.read(scope)).toEqual(profile)
  expect(restored.promptPacks.list('writing.screenplay', 'en').find(m => m.key === 'continuity'))
    .toMatchObject({ source: 'default', rev: 2 })
  reopened.read(db => {
    expect(db.all("SELECT version FROM hua_migrations WHERE module = 'chains' ORDER BY version")).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }])
    const module = db.get("SELECT id, rev, deleted_at FROM prompt_modules WHERE locale='en' AND chain_key='writing.screenplay' AND module_key='continuity'")!
    expect(module.deleted_at).toBeNull()
    expect(db.get('SELECT rev, op FROM cloud_outbox WHERE entity_id=? ORDER BY rev DESC LIMIT 1', [module.id!]))
      .toEqual({ rev: module.rev, op: 'upsert' })
    expect(db.all('SELECT DISTINCT entity_type FROM cloud_outbox ORDER BY entity_type'))
      .toEqual(['prompt_module', 'prompt_package', 'style_profile'].map(entity_type => ({ entity_type })))
  })
})

it('outbox 插入失败时回滚同一事务的模块与包版本', async () => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = await install(database)
  const key = ['writing.screenplay', 'en', 'continuity'] as const
  const initial = ctx.promptPacks.list(key[0], key[1]).find(item => item.key === key[2])!
  const saved = ctx.promptPacks.save(...key, { content: 'Keep', isEnabled: true }, initial)
  const before = database.read(db => db.all('SELECT * FROM cloud_outbox'))
  database.transaction(db => { db.exec(`CREATE TRIGGER refuse_update BEFORE INSERT ON cloud_outbox
    WHEN NEW.entity_type = 'prompt_package' BEGIN SELECT RAISE(ABORT, 'outbox failure'); END`) })
  expect(() => ctx.promptPacks.reset(...key, saved)).toThrow()
  expect(ctx.promptPacks.list('writing.screenplay', 'en').find(m => m.key === 'continuity')).toEqual(saved)
  expect(database.read(db => db.all('SELECT * FROM cloud_outbox'))).toEqual(before)
})
