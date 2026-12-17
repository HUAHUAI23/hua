import { dirname, join } from 'node:path'
import { Config, HuaDatabase, openTestDatabase, type HuaDb } from '@hua/db'
import { newCanvasId, newProjectId } from '@hua/ids'
import { Context } from '@deepseek-ai/cordis'
import * as styleProfiles from '@hua/style-profiles'
import { describe, expect, it, onTestFinished } from 'vitest'

const profile = {
  summary: '低饱和的胶片质感',
  image: { prompt: '柔和侧光，细腻胶片颗粒', negativePrompt: '过度锐化' },
  video: { prompt: '稳定缓慢的镜头运动', negativePrompt: '剧烈抖动' },
  referenceNotes: ['保留暖灰色阴影'],
  sourceText: '用户手工确认',
} satisfies styleProfiles.StyleProfileInput

async function install(database: HuaDb) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  const plugin = ctx.plugin(styleProfiles)
  await plugin
  return { ctx, plugin }
}

function outbox(database: HuaDb, id?: string) {
  return database.read(db => db.all(
    `SELECT entity_type, entity_id, rev, op FROM cloud_outbox ${id ? 'WHERE entity_id=? ' : ''}ORDER BY rowid`,
    id ? [id] : [],
  ))
}

describe('persistent style profiles', () => {
  it('creates, reads and updates one profile per scope with optimistic revisions', async () => {
    const { database, cleanup } = openTestDatabase()
    onTestFinished(cleanup)
    const { ctx } = await install(database)
    const project = { kind: 'project', id: newProjectId() } as const
    const canvas = { kind: 'canvas', id: newCanvasId() } as const

    expect(ctx.styleProfiles.read(project)).toBeUndefined()
    const first = ctx.styleProfiles.save(project, profile, null)
    expect(first).toMatchObject({ scope: project, rev: 1, ...profile })
    expect(ctx.styleProfiles.read(project)).toEqual(first)
    expect(ctx.styleProfiles.read(canvas)).toBeUndefined()

    const second = ctx.styleProfiles.save(project, { ...profile, summary: '第二版' }, first.rev)
    expect(second).toMatchObject({ id: first.id, scope: project, rev: 2, summary: '第二版' })
    expect(() => ctx.styleProfiles.save(project, profile, first.rev))
      .toThrow(expect.objectContaining({ code: 'HUA_STYLE_PROFILE_REV_CONFLICT', currentRev: 2 }))
    expect(outbox(database, first.id)).toEqual([
      { entity_type: 'style_profile', entity_id: first.id, rev: 1, op: 'upsert' },
      { entity_type: 'style_profile', entity_id: first.id, rev: 2, op: 'upsert' },
    ])
  })

  it('keeps project and standalone canvas profiles isolated', async () => {
    const { database, cleanup } = openTestDatabase()
    onTestFinished(cleanup)
    const { ctx } = await install(database)
    const project = { kind: 'project', id: newProjectId() } as const
    const canvas = { kind: 'canvas', id: newCanvasId() } as const

    const projectProfile = ctx.styleProfiles.save(project, profile, null)
    const canvasProfile = ctx.styleProfiles.save(canvas, { ...profile, summary: '独立画布' }, null)
    expect(projectProfile.id).not.toBe(canvasProfile.id)
    expect(ctx.styleProfiles.read(project)?.summary).toBe(profile.summary)
    expect(ctx.styleProfiles.read(canvas)?.summary).toBe('独立画布')
    expect(database.read(db => db.all('SELECT scope_kind, scope_id, rev FROM style_profiles ORDER BY scope_kind')))
      .toEqual([
        { scope_kind: 'canvas', scope_id: canvas.id, rev: 1 },
        { scope_kind: 'project', scope_id: project.id, rev: 1 },
      ])
  })

  it('replays the migration on reopen and resumes the row revision', async () => {
    const { database, path, cleanup } = openTestDatabase()
    onTestFinished(cleanup)
    const { ctx, plugin } = await install(database)
    const project = { kind: 'project', id: newProjectId() } as const
    const first = ctx.styleProfiles.save(project, profile, null)
    await plugin.dispose()
    database.close()

    const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: join(dirname(path), 'backups') })
    onTestFinished(() => { reopened.close() })
    reopened.registerMigrations('style_profiles', styleProfiles.STYLE_PROFILE_MIGRATIONS)
    reopened.registerBackupTable({ table: 'style_profiles', entityType: 'style_profile' })
    const service = styleProfiles.createStyleProfilesService(reopened)
    expect(service.read(project)).toEqual(first)
    const second = service.save(project, { ...profile, summary: '重开后保存' }, first.rev)
    expect(second).toMatchObject({ id: first.id, rev: 2, summary: '重开后保存' })
    expect(reopened.read(db => db.all("SELECT version FROM hua_migrations WHERE module='style_profiles'")))
      .toEqual([{ version: 1 }])
  })
})
