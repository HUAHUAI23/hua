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

it('重启重放迁移，重置覆盖保留墓碑，备份只包含提示词和风格', async () => {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = await install(database)
  const key = ['writing.screenplay', 'en', 'continuity'] as const
  const saved = ctx.promptPacks.save(...key, { content: 'Keep', isEnabled: true }, null)
  const scope = { kind: 'project', id: newProjectId() } as const
  const profile = ctx.styleProfiles.save(scope, { summary: '夜景', image: { prompt: '暗' }, video: { prompt: '慢' } }, null)
  ctx.promptPacks.reset(...key, saved.rev)
  database.close()

  const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
  onTestFinished(() => { reopened.close() })
  const restored = await install(reopened)
  expect(restored.styleProfiles.read(scope)).toEqual(profile)
  expect(restored.promptPacks.list('writing.screenplay', 'en').find(m => m.key === 'continuity'))
    .toMatchObject({ source: 'default', rev: 2 })
  reopened.read(db => {
    expect(db.all("SELECT version FROM hua_migrations WHERE module = 'chains' ORDER BY version")).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }])
    const deleted = db.get('SELECT id, deleted_at FROM prompt_modules')!
    expect(deleted.deleted_at).toEqual(expect.any(Number))
    expect(db.all('SELECT entity_type, entity_id, rev, op FROM cloud_outbox ORDER BY rowid')).toEqual([
      { entity_type: 'prompt_module', entity_id: deleted.id, rev: 1, op: 'upsert' },
      { entity_type: 'style_profile', entity_id: profile.id, rev: 1, op: 'upsert' },
      { entity_type: 'prompt_module', entity_id: deleted.id, rev: 2, op: 'delete' },
    ])
  })
})

it('outbox 插入失败时回滚同一事务的墓碑', async () => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = await install(database)
  const key = ['writing.screenplay', 'en', 'continuity'] as const
  const saved = ctx.promptPacks.save(...key, { content: 'Keep', isEnabled: true }, null)
  database.transaction(db => { db.exec(`CREATE TRIGGER refuse_delete BEFORE INSERT ON cloud_outbox
    WHEN NEW.op = 'delete' BEGIN SELECT RAISE(ABORT, 'outbox failure'); END`) })
  expect(() => ctx.promptPacks.reset(...key, saved.rev)).toThrow()
  expect(ctx.promptPacks.list('writing.screenplay', 'en').find(m => m.key === 'continuity')).toEqual(saved)
  expect(database.read(db => db.all('SELECT rev, op FROM cloud_outbox'))).toEqual([{ rev: 1, op: 'upsert' }])
})
