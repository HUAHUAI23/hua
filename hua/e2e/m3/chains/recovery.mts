/** 从 SQLite 快照和独立媒体副本启动新 Host，核实已写画布的计划。 */
import { createHash } from 'node:crypto'
import { copyFile, cp, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as canvas from '@hua/canvas-yjs'
import * as chains from '@hua/chains'
import * as db from '@hua/db'
import type { CanvasId, MediaObjectId } from '@hua/ids'
import { Config } from '@hua/media-store'
import { expect, vi } from 'vitest'
import { Store } from '../../../packages/media/media-store/src/store.ts'

function ledger(database: db.HuaDb) {
  return database.read(sql => ({
    references: sql.all('SELECT * FROM media_refs ORDER BY id'),
    requests: sql.all('SELECT id, usage_json, outcome_json FROM chain_runs ORDER BY id'),
    charges: sql.all('SELECT call_ref, currency, cost_ref FROM usage_records ORDER BY id'),
    attempts: sql.all('SELECT * FROM gen_task_attempts ORDER BY rowid'),
    movies: sql.all('SELECT task_id, status, output_media_id FROM local_tasks ORDER BY task_id'),
  }))
}

async function digest(store: Context['mediaStore'], id: MediaObjectId) {
  return createHash('sha256').update(await readFile(store.pathFor(id))).digest('hex')
}

export async function verifyRecovery(
  source: Context, home: string, canvasId: CanvasId, runId: chains.ChainRunId, movies: MediaObjectId[],
) {
  const pending = source.chainStore.pendingApplications(runId)
  expect(pending).toHaveLength(1)
  const receipt = pending[0]!.evidence
  expect(receipt).toMatchObject({ kind: 'plan' })
  const snapshot = source.canvas.read(canvasId)
  const before = ledger(source.huaDb)
  expect(before.references.length).toBeGreaterThan(0)
  expect(before.attempts).toHaveLength(4)
  expect(before.movies.map(row => row.status).sort()).toEqual(['cancelled', 'succeeded', 'succeeded'])
  expect(before.charges).toHaveLength(13)
  expect(before.charges.reduce((sum, row) => sum + Number(row.cost_ref), 0)).toBeCloseTo(0.00364, 8)
  const root = join(home, 'restore')
  await mkdir(root)
  const path = join(root, 'hua.db')
  await copyFile(source.huaDb.backup(), path)
  await cp(join(home, 'media'), join(root, 'media'), { recursive: true })
  const restored = new Context()
  try {
    await restored.plugin(db, { path, backupDirectory: join(root, 'backups') })
    await restored.plugin(canvas)
    const start = vi.fn(() => { throw new Error('恢复期间禁止派发') })
    restored.provide('jobs', { start })
    restored.provide('documents', source.documents)
    restored.provide('storyAssets', source.storyAssets)
    restored.provide('styleProfiles', source.styleProfiles)
    restored.provide('generation', source.generation)
    await restored.plugin(chains)
    const media = new Store(restored.huaDb, root, Config({}))
    const insert = vi.spyOn(restored.canvas, 'insertPlan')
    for (let i = 0; i < 2; i++) {
      expect(restored.chains.apply(runId, { kind: 'all' }, { author: 'person' })).toEqual(receipt)
      expect(restored.chainStore.pendingApplications(runId)).toEqual([])
      expect(restored.chains.outcome(runId)?.receipts).toEqual([receipt])
    }
    expect(insert).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(restored.canvas.read(canvasId)).toEqual(snapshot)
    expect(ledger(restored.huaDb)).toEqual(before)
    for (const id of movies) {
      expect(before.movies.some(row => row.output_media_id === id)).toBe(true)
      expect(await digest(media, id)).toEqual(await digest(source.mediaStore, id))
    }
  } finally {
    await restored.fiber.dispose()
  }
}
