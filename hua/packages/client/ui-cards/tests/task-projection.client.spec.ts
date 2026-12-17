import { describe, expect, it, vi } from 'vitest'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import type { GenerateImagePresentation } from '../src/client/router.ts'
import {
  initialTaskProjection, mergeTaskSnapshot, TaskProjectionStore,
} from '../src/client/task-projection.ts'

function makeMeta(overrides: Partial<GenerateImagePresentation> = {}): GenerateImagePresentation {
  return {
    schema: 'hua.generate-image.v1',
    version: 1,
    taskId: newGenTaskId(),
    jobId: 'job-1',
    canvasId: newCanvasId(),
    nodeId: newNodeId(),
    status: 'queued',
    modelName: 'GPT Image 1',
    estimate: { amount: 0.25, currency: 'USD' },
    mediaIds: [],
    ...overrides,
  }
}

describe('task projection', () => {
  it('merges snapshots by monotonic statusVersion and ignores out-of-order or duplicate events', () => {
    const meta = makeMeta()
    const mediaId = newMediaObjectId()
    const initial = initialTaskProjection(meta)
    expect(initial.status).toBe('queued')
    expect(initial.statusVersion).toBe(0)
    expect(initial.fromHost).toBe(false)

    // Out-of-order delivery: running (v3) arrives before submitting (v2) and queued (v1)
    const v3 = mergeTaskSnapshot(initial, {
      taskId: meta.taskId,
      status: 'running',
      statusVersion: 3,
      source: 'byok',
      media: [],
    })
    expect(v3.status).toBe('running')
    expect(v3.statusVersion).toBe(3)
    expect(v3.fromHost).toBe(true)

    const staleV2 = mergeTaskSnapshot(v3, {
      taskId: meta.taskId,
      status: 'submitting',
      statusVersion: 2,
      media: [],
    })
    expect(staleV2).toBe(v3)

    // Duplicate event at the same statusVersion (v3) is ignored
    const duplicateV3 = mergeTaskSnapshot(v3, {
      taskId: meta.taskId,
      status: 'downloading',
      statusVersion: 3,
      media: [],
    })
    expect(duplicateV3).toBe(v3)

    // Unrelated taskId is ignored
    const unrelated = mergeTaskSnapshot(v3, {
      taskId: newGenTaskId(),
      status: 'failed',
      statusVersion: 99,
      media: [],
    })
    expect(unrelated).toBe(v3)

    // Newer settled snapshot (v4) advances state and attaches Host-generated media URLs
    const v4 = mergeTaskSnapshot(v3, {
      taskId: meta.taskId,
      status: 'succeeded',
      statusVersion: 4,
      source: 'byok',
      media: [{
        id: mediaId,
        thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
        fullUrl: `/hua/media/${mediaId}`,
      }],
    })
    expect(v4.status).toBe('succeeded')
    expect(v4.statusVersion).toBe(4)
    expect(v4.mediaIds).toEqual([mediaId])
    expect(v4.media[0]?.thumbUrl).toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)
  })

  it('deduplicates card ownership per taskId and notifies subscribers only on version advance', () => {
    const store = new TaskProjectionStore()
    const meta = makeMeta()
    expect(store.claim(meta.taskId, 'call-1')).toBe(true)
    expect(store.claim(meta.taskId, 'call-2')).toBe(false)
    expect(store.claim(meta.taskId, 'call-1')).toBe(true)

    store.seed(meta)
    const listener = vi.fn()
    const off = store.subscribe(meta.taskId, listener)

    store.apply({ taskId: meta.taskId, status: 'running', statusVersion: 2, media: [] })
    store.apply({ taskId: meta.taskId, status: 'queued', statusVersion: 1, media: [] })
    store.apply({ taskId: meta.taskId, status: 'running', statusVersion: 2, media: [] })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.get(meta.taskId)?.status).toBe('running')

    off()
    const ownerChanged = vi.fn()
    const offOwner = store.subscribeOwner(meta.taskId, ownerChanged)
    store.release(meta.taskId, 'call-2')
    expect(ownerChanged).not.toHaveBeenCalled()
    expect(store.claim(meta.taskId, 'call-2')).toBe(false)
    expect(store.isOwner(meta.taskId, 'call-1')).toBe(true)
    expect(store.isOwner(meta.taskId, 'call-2')).toBe(false)
    store.release(meta.taskId, 'call-1')
    expect(ownerChanged).toHaveBeenCalledTimes(1)
    expect(store.isOwner(meta.taskId, 'call-2')).toBe(true)
    expect(store.claim(meta.taskId, 'call-2')).toBe(true)
    offOwner()
  })
})
