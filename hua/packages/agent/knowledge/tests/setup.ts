/** 每个用例独立的应用数据目录和本地文件服务。 */
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { openTestDatabase } from '@hua/db'
import { newProjectId } from '@hua/ids'
import { onTestFinished, vi } from 'vitest'
import * as plugin from '../src/index.ts'

export async function libraryFixture(limits: Partial<plugin.Config> = {}) {
  const { database, path, cleanup } = openTestDatabase()
  const home = dirname(path)
  vi.stubEnv('HUA_HOME', home)
  onTestFinished(() => { vi.unstubAllEnvs(); cleanup() })
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const projectId = newProjectId()
  await ctx.plugin(LocalFileSystem, { cwd: home })
  ctx.provide('canvas', { workspaces: () => [{ projectId, path: home, title: 'A', sessionIds: [] }] })
  ctx.provide('huaDb', database)
  await ctx.plugin(plugin, { maxScanEntries: 100, maxFileBytes: 1000, maxSearchResults: 5, ...limits })
  const library = ctx.knowledge.createLibrary({ name: '港口' })
  const workspace = join(home, 'knowledge', library.id)
  mkdirSync(workspace, { recursive: true })
  const at = (path: string) => join(workspace, path)
  return { ctx, files: ctx.knowledgeFiles, scope: { libraryId: library.id }, projectId, workspace, at, home, library }
}
