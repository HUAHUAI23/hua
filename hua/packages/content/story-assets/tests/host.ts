/** Shared Host with SQLite and a media reference stub for plugin tests. */
import { Context } from '@deepseek-ai/cordis'
import type { HuaDb } from '@hua/db'
import type { MediaDerive, MediaStore } from '@hua/media-store'
import * as assets from '@hua/story-assets'
import { onTestFinished } from 'vitest'

/** @param database - isolated test database. @returns The Host and its disposable story assets plugin. */
export async function install(database: HuaDb) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  ctx.provide('mediaDerive', { imageLineage: () => undefined } as Pick<MediaDerive, 'imageLineage'> as MediaDerive)
  ctx.provide('mediaStore', {
    registerOwnerKind: () => () => undefined,
    ref() {},
    unref() {},
  } as Pick<MediaStore, 'registerOwnerKind' | 'ref' | 'unref'> as MediaStore)
  const plugin = ctx.plugin(assets)
  await plugin
  return { ctx, plugin }
}
