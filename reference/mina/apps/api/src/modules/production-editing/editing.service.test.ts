import { describe, expect, test } from 'bun:test'
import type { Edit } from '@mina/contracts/modules/production/edit-protocol'
import type { MinaDbClient } from '../../db/client'
import { FakeSeriesRepository } from '../../test/doubles/series/fake-series.repository'
import { EditingRepository, type EditingScope } from './editing.repository'
import { EditingService } from './editing.service'

const scope: EditingScope = { accountId: 'account', projectId: 'project', episodeId: 'episode', workflowId: 'workflow' }
const edit = (): Edit => ({ mode: 'storyboard', clips: [
  { id: 'clip-a', shotId: 'shot-a', take: { mediaObjectId: 'video-a' }, in: 0, out: 4000, audio: 'keep', note: 'Opening' },
  { id: 'clip-b', shotId: 'shot-b', take: { mediaObjectId: 'video-b' }, in: 1000, out: 5000, audio: 'mute', note: 'Closing' },
] })

class MemoryEditingRepository extends EditingRepository {
  readonly series = new FakeSeriesRepository()
  readonly protectedIds = new Set<string>()
  readonly available = new Map<string, { id: string; kind: 'video'; durationSeconds: string; metadata: null }>(
    ['video-a', 'video-b'].map(id => [id, { id, kind: 'video', durationSeconds: '5', metadata: null }]),
  )
  constructor() { super({} as MinaDbClient) }
  override locked<T>(input: EditingScope, run: Parameters<EditingRepository['locked']>[1]): Promise<T> {
    return this.series.withStudioWrite({ accountId: input.accountId, projectId: input.projectId }, repo => run(repo, async ids => { ids.forEach(id => this.protectedIds.add(id)) })) as Promise<T>
  }
  override current(input: EditingScope) { return this.series.findDocument(input.accountId, { type: 'project', id: input.projectId }, 'edit', input.episodeId) }
  override version(input: EditingScope, documentId: string, version: number) { return this.series.findVersion(input.accountId, documentId, version) }
  override async media(_input: EditingScope, ids: string[]) { return ids.flatMap(id => this.available.has(id) ? [this.available.get(id)!] : []) }
  override async history(input: EditingScope, documentId: string, before: number | undefined, limit: number) {
    const rows = await this.series.listRevisions({ accountId: input.accountId, documentId, limit, ...(before ? { cursor: String(before) } : {}) })
    return rows.items.map(row => ({ version: row.version, actorType: row.actorType ?? 'system', at: new Date(row.authoredAt ?? row.createdAt), hash: null }))
  }
}

describe('versioned production editing', () => {
  test('agent finalization checks the content hash inside the version lock', async () => {
    const service = new EditingService(new MemoryEditingRepository())
    const saved = await service.save(scope, { baseVersion: 0, edit: edit() }, 'agent')
    await expect(service.finalize(scope, 1, 'agent', undefined, 'wrong-hash')).rejects.toMatchObject({ status: 409 })
    expect((await service.get(scope)).current?.state).toBe('draft')
    expect(await service.finalize(scope, 1, 'agent', undefined, saved.current!.hash)).toMatchObject({ current: { state: 'finalized' } })
  })
  test('finalization pins the export and a subsequent edit returns to draft', async () => {
    const repository = new MemoryEditingRepository(), service = new EditingService(repository)
    const first = await service.save(scope, { baseVersion: 0, edit: edit() }, 'person', 'user')
    expect(first.current?.version).toBe(1)
    await expect(service.export(scope)).rejects.toMatchObject({ status: 409 })
    const finalized = await service.finalize(scope, 1, 'person', 'user')
    const output = await service.export(scope)
    expect(output).toMatchObject({ audioCrossfadeMs: 30, durationMs: 8000, sourceEdit: { version: finalized.current.version, hash: finalized.current.hash }, clips: [{ trimStartMs: 0, trimEndMs: 4000 }, { trimStartMs: 1000, trimEndMs: 5000, audio: 'mute' }] })
    const next = edit(); next.clips[0]!.out = 3000
    const saved = await service.save(scope, { baseVersion: finalized.current.version, edit: next }, 'agent')
    expect(saved.current).toMatchObject({ state: 'draft', by: 'agent' })
    expect(saved.current).not.toHaveProperty('finalizedBy')
    await expect(service.export(scope)).rejects.toMatchObject({ status: 409 })
    await expect(service.finalize(scope, finalized.current.version, 'person')).rejects.toMatchObject({ status: 409 })
  })

  test('independent concurrent changes merge; competing changes return both inputs without writing', async () => {
    const repository = new MemoryEditingRepository(), service = new EditingService(repository)
    await service.save(scope, { baseVersion: 0, edit: edit() }, 'agent')
    const person = edit(); person.clips[0]!.out = 3000
    await service.save(scope, { baseVersion: 1, edit: person }, 'person')
    const agent = edit(); agent.clips[1]!.note = 'Keep the pause'
    const merged = await service.save(scope, { baseVersion: 1, edit: agent }, 'agent')
    expect(merged).toMatchObject({ merged: true, current: { version: 3, edit: { clips: [{ out: 3000, lastEditedBy: 'person' }, { note: 'Keep the pause', lastEditedBy: 'agent' }] } } })
    agent.clips[0]!.out = 2000
    const conflict = await service.save(scope, { baseVersion: 1, edit: agent }, 'agent')
    expect(conflict).toMatchObject({ conflict: true, current: { version: 3 }, conflicts: [{ clipId: 'clip-a', field: 'out', current: 3000, incoming: 2000 }] })
    expect((await service.get(scope)).current?.version).toBe(3)
  })

  test('clamps physical bounds, rejects missing media and invalid base versions, and protects old takes', async () => {
    const repository = new MemoryEditingRepository(), service = new EditingService(repository)
    const overshot = edit(); overshot.clips[1]!.out = 7000
    const saved = await service.save(scope, { baseVersion: 0, edit: overshot }, 'person')
    expect(saved).toMatchObject({ current: { edit: { clips: [{}, { out: 5000 }] } }, corrections: [expect.stringContaining('7000')] })
    expect([...repository.protectedIds].sort()).toEqual(['video-a', 'video-b'])
    await service.save(scope, { baseVersion: 1, edit: { mode: 'free', clips: [] } }, 'person')
    expect([...repository.protectedIds].sort()).toEqual(['video-a', 'video-b'])
    await expect(service.save(scope, { baseVersion: 99, edit: edit() }, 'agent')).rejects.toMatchObject({ status: 409 })
    repository.available.delete('video-a')
    await expect(service.save(scope, { baseVersion: 2, edit: edit() }, 'person')).rejects.toMatchObject({ status: 422 })
    expect((await service.get(scope)).current?.version).toBe(2)
    expect((await service.get({ ...scope, accountId: 'other' })).current).toBeNull()
  })

  test('retries are idempotent and history pages restore complete earlier versions', async () => {
    const repository = new MemoryEditingRepository(), service = new EditingService(repository)
    await service.save(scope, { baseVersion: 0, edit: edit() }, 'agent', undefined, 'request-a')
    expect(await service.save(scope, { baseVersion: 0, edit: edit() }, 'agent', undefined, 'request-a')).toMatchObject({ current: { version: 1 } })
    for (let version = 1; version <= 4; version++) {
      const next = edit(); next.clips[0]!.note = `Revision ${version}`
      await service.save(scope, { baseVersion: version, edit: next }, 'person')
    }
    const page = await service.history(scope, undefined, 2)
    expect(page).toMatchObject({ items: [{ version: 4 }, { version: 3 }], nextBefore: 3 })
    expect(await service.history(scope, page.nextBefore, 2)).toMatchObject({ items: [{ version: 2 }, { version: 1 }] })
    expect((await service.version(scope, 1)).current.edit).toMatchObject(edit())
    await expect(service.version(scope, 99)).rejects.toMatchObject({ status: 404 })
  })
})
