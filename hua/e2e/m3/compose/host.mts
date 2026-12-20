/** 每个场景独占 SQLite、MED 原件与受管 FFmpeg，手动启动 TSK 便于观察排队状态。 */
import { createHash } from 'node:crypto'
import { readdirSync, statSync, statfsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { TestContext } from 'node:test'
import { createPersistentComposeExecutor, projectComposeMedia, providePersistentCompose } from '@hua/compose'
import { openTestDatabase } from '@hua/db'
import { createPersistentLocalTasks, LOCAL_TASK_MIGRATIONS } from '@hua/gen-tasks'
import { newMediaObjectId, newProjectId } from '@hua/ids'
import { Config, MEDIA_MIGRATIONS } from '@hua/media-store'
import { Store } from '../../../packages/media/media-store/src/store.ts'
import { buildCanonicalDissolve8sEdl, createManagedFfmpeg, generateHeterogeneousSamples } from '../../compose-fixtures/index.ts'

function diskBytes(root: string): number {
  let bytes = 0
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) bytes += diskBytes(path)
    else if (entry.isFile()) {
      const stat = statSync(path)
      bytes += Number.isFinite(stat.blocks) ? stat.blocks * 512 : stat.size
    }
  }
  return bytes
}

export async function host(t: TestContext, mode: 'queue' | 'render' = 'render') {
  const managed = await createManagedFfmpeg({ timeoutMs: 120_000 })
  const { ctx, ffmpeg } = managed
  const { database, path, cleanup } = openTestDatabase()
  t.after(async () => {
    try { await managed.dispose() } finally { cleanup() }
  })
  database.registerMigrations('media', MEDIA_MIGRATIONS)
  database.registerMigrations('local_tasks', LOCAL_TASK_MIGRATIONS)
  database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
  const home = dirname(path)
  const root = join(home, 'render')
  const workRoot = join(root, 'work')
  await mkdir(workRoot, { recursive: true })
  const projectId = newProjectId()
  const store = new Store(database, root, Config({}), ffmpeg)
  store.registerOwnerKind('sample', 'local')
  store.registerOwnerScope('sample', () => projectId)
  const samples = await generateHeterogeneousSamples(managed, home, t.signal)
  const ingest = async (file: string) => (await store.importFile(file, {
    purpose: 'upload', owner: { kind: 'sample', id: projectId, role: 'input' }, signal: t.signal,
  })).id
  const edl = buildCanonicalDissolve8sEdl({
    clipA: await ingest(samples.landscape24fpsAudio),
    clipB: await ingest(samples.portrait25fpsSilent),
    bgm: await ingest(samples.bgmAudio),
  })
  const tasks = createPersistentLocalTasks({ database, events: ctx, startJob: spec => ctx.jobs.start(spec) })
  ctx.effect(() => () => tasks.dispose())
  ctx.provide('huaDb', database)
  ctx.provide('localTasks', tasks)
  ctx.provide('mediaStore', store)
  const options = {
    workRoot, mediaStore: store, media: projectComposeMedia(store), ffmpeg,
    availableBytes() {
      const { bavail, bsize } = statfsSync(root)
      return bavail * bsize
    },
  }
  const executor = createPersistentComposeExecutor(options, store)
  const stages: Record<string, number> = {}
  let peakBytes = 0
  // 入队基准只预置项目可用的 MED 元数据，实际写入 120 条不同的运行态引用。
  if (mode === 'queue') {
    edl.clips = Array.from({ length: 120 }, () => ({ ...edl.clips[0]!, mediaId: newMediaObjectId(), dissolveMs: 0 }))
    database.transaction(db => {
      for (const { mediaId } of edl.clips) {
        db.writeSyncable('media_objects', {
          id: mediaId, mime: 'video/mp4', sha256: createHash('sha256').update(mediaId).digest('hex'),
          bytes: 100, duration_ms: 5000, purpose: 'upload', source_kind: 'file', status: 'ready',
        })
      }
    })
  }
  const cached = new Set(edl.clips.map(clip => clip.mediaId))
  providePersistentCompose(ctx, mode === 'queue' ? {
    media: (project, id) => project === projectId && cached.has(id) ? { kind: 'video', durationMs: 5000 } : undefined,
  } : options, {
    ...executor,
    run(execution, snapshot) {
      const baseline = diskBytes(root)
      let previous = performance.now()
      return executor.run({
        ...execution,
        reportProgress(progress) {
          const now = performance.now()
          stages[progress.stage] = (stages[progress.stage] ?? 0) + now - previous
          peakBytes = Math.max(peakBytes, diskBytes(root) - baseline)
          execution.reportProgress(progress)
          previous = performance.now()
        },
      }, snapshot)
    },
  })
  return { ctx, projectId, tasks, store, home, edl, ffmpeg, database, metrics: () => ({ stages, peakBytes }) }
}
