import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import * as plugin from '@hua/knowledge'
import { migrations } from '@hua/knowledge/migrations'
import { expect, it, onTestFinished, vi } from 'vitest'

function fixture() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  const workspace = dirname(path)
  const initializeDefault = vi.fn(async () => ({ workspace: { path: workspace } }))
  ctx.provide('workspaceController', { initializeDefault })
  return { ctx, database, workspace, initializeDefault }
}

it('does not initialize a workspace or create a directory for empty databases', async () => {
  const { ctx, workspace, initializeDefault } = fixture()
  await ctx.plugin(plugin)
  expect(await ctx.knowledge.catalog(workspace, new AbortController().signal)).toEqual({ files: [], truncated: false })
  expect(initializeDefault).not.toHaveBeenCalled()
  expect(existsSync(join(workspace, '知识库'))).toBe(false)
})

it('uses the Host default workspace once for legacy data and leaves no backup registration', async () => {
  const { ctx, database, workspace, initializeDefault } = fixture()
  database.registerMigrations('knowledge', migrations.slice(0, 1))()
  database.transaction(db => {
    db.exec(`
      INSERT INTO knowledge_collections VALUES ('1','场景',1,1,NULL,1,'d');
      INSERT INTO knowledge_entries VALUES ('1','1','text','雨','正文','1',1,1,NULL,1,'d');
    `)
  })
  const first = ctx.plugin(plugin)
  await first
  await vi.waitFor(() => {
    expect(readFileSync(join(workspace, '知识库', '场景', '雨.md'), 'utf8')).toBe('正文')
  })
  expect(() => {
    database.transaction(db => { db.writeSyncable('knowledge_collections', { id: '2', name: '新资料' }) })
  }).toThrow(expect.objectContaining({ code: 'HUA_DB_TABLE_NOT_SYNCABLE' }))
  await first.dispose()
  await ctx.plugin(plugin)
  expect(initializeDefault).toHaveBeenCalledTimes(1)
})
