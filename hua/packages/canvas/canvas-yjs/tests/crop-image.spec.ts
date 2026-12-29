import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { type GenTaskId, newGenTaskId, newProjectId } from '@hua/ids'
import { executeImageEdit } from '@hua/media-derive'
import * as mediaStorePlugin from '@hua/media-store'
import { createTestEnvironment } from '@hua/test-support'
import { assert, describe, expect, it, onTestFinished, vi } from 'vitest'
import { MediaGc } from '../../../media/media-store/src/gc.ts'
import { Store } from '../../../media/media-store/src/store.ts'
import { captureNodes, pasteNodes } from '../src/clipboard.ts'
import * as canvasYjs from '../src/index.ts'
import { nodeSize } from '../src/types.ts'

function makeSolidPng(width: number, height: number, rgb: readonly [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const typeBytes = Buffer.from(type, 'ascii')
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
    return Buffer.concat([len, typeBytes, data, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const rowBytes = 1 + width * 3
  const raw = Buffer.alloc(height * rowBytes)
  for (let y = 0; y < height; y++) {
    const base = y * rowBytes
    raw[base] = 0
    for (let x = 0; x < width; x++) {
      const px = base + 1 + x * 3
      raw[px] = (rgb[0] + x) & 0xff
      raw[px + 1] = (rgb[1] + y) & 0xff
      raw[px + 2] = rgb[2]
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const canvasConfig: canvasYjs.Config = {
  snapshotUpdateThreshold: 50,
  snapshotIdleMs: 60_000,
  maxFrameBytes: 1_048_576,
  ackTimeoutMs: 30_000,
}

async function createCanvasCropFixture() {
  const env = await createTestEnvironment()
  const ctx = new Context()
  onTestFinished(async () => {
    try {
      await ctx.fiber.dispose()
    } finally {
      await env.cleanup()
    }
  })
  const previousHome = process.env.HUA_HOME
  process.env.HUA_HOME = env.home
  onTestFinished(() => {
    if (previousHome === undefined) delete process.env.HUA_HOME
    else process.env.HUA_HOME = previousHome
  })

  ctx.provide('huaDb', env.database)
  await ctx.plugin(mediaStorePlugin, mediaStorePlugin.Config({})).await()
  await ctx.plugin(canvasYjs, canvasConfig).await()

  const imagePath = join(env.home, 'scene.png')
  await writeFile(imagePath, makeSolidPng(160, 90, [40, 120, 220]))
  const imported = await ctx.mediaStore.importFile(imagePath, { purpose: 'upload' })
  return { ctx, env, imported, imagePath }
}

async function createGenerationFixture() {
  const fixture = await createCanvasCropFixture()
  const { ctx, imported } = fixture
  const projectId = newProjectId()
  const canvasMeta = ctx.canvas.create({ title: '分镜画布', projectId })
  const personOrigin = { author: 'person', clientId: 'client-1' } as const

  const { created } = ctx.canvas.apply(canvasMeta.id, [{
    op: 'add_node',
    tempId: 'img',
    node: { nodeType: 'image_generation', title: '镜头 1', prompt: '原提示词' },
  }], personOrigin)
  const nodeId = created.img
  assert.isDefined(nodeId)

  const initialTaskId = newGenTaskId()
  const currentNode = ctx.canvas.read(canvasMeta.id).nodes.find(item => item.id === nodeId)
  assert.isDefined(currentNode)
  assert(currentNode.data.nodeType === 'image_generation')
  ctx.canvasYjs.transact(canvasMeta.id, { author: 'plan', planRunId: 'run-1' }, [{
    kind: 'write_node',
    node: {
      ...currentNode,
      data: {
        ...currentNode.data,
        mediaView: {
          versions: [{ taskId: initialTaskId, mediaIds: [imported.id] }],
          selected: { taskId: initialTaskId, index: 0 },
        },
      },
    },
  }])
  return { ...fixture, projectId, canvasMeta, nodeId, personOrigin, initialTaskId }
}

describe('CanvasService.cropImage', () => {
  it('appends and selects a cropped version on image_generation nodes, grants project access, and supports person and agent single-step undo/redo', async () => {
    const { ctx, imported, projectId, canvasMeta, nodeId, personOrigin, initialTaskId } = await createGenerationFixture()
    const personCrop = await ctx.canvas.cropImage?.({
      canvasId: canvasMeta.id,
      nodeId,
      rect: { x: 10, y: 5, width: 80, height: 80 },
      aspect: '1:1',
    }, personOrigin)
    assert.isDefined(personCrop)

    expect(personCrop.mediaId).not.toBe(imported.id)
    expect(personCrop.width).toBe(80)
    expect(personCrop.height).toBe(80)
    expect(personCrop.versionNumber).toBe(2)
    expect(ctx.mediaStore.projectAccess(projectId, personCrop.mediaId)).toBe(true)
    expect(ctx.mediaDerive.imageLineage(personCrop.mediaId)).toMatchObject({
      sourceMediaIds: [imported.id],
      kind: 'crop',
    })

    const afterCrop = ctx.canvas.read(canvasMeta.id).nodes.find(item => item.id === nodeId)
    assert(afterCrop?.data.nodeType === 'image_generation')
    expect(afterCrop.data.mediaView.versions).toHaveLength(2)
    expect(afterCrop.data.mediaView.selected).toBeUndefined()
    expect(afterCrop.data.mediaView.versions[1]?.mediaIds).toEqual([personCrop.mediaId])

    // Person undo restores v1 and previous pinned selection in one step; redo brings v2 back.
    ctx.canvas.undo(canvasMeta.id, personOrigin)
    const undone = ctx.canvas.read(canvasMeta.id).nodes.find(item => item.id === nodeId)
    assert(undone?.data.nodeType === 'image_generation')
    expect(undone.data.mediaView.versions).toHaveLength(1)
    expect(undone.data.mediaView.selected).toEqual({ taskId: initialTaskId, index: 0 })
    expect(ctx.mediaStore.projectAccess(projectId, personCrop.mediaId)).toBe(false)

    ctx.canvas.redo(canvasMeta.id, personOrigin)
    expect(ctx.mediaStore.projectAccess(projectId, personCrop.mediaId)).toBe(true)

    // Switch back to original v1 explicitly, then let Agent crop from v1 with ratio + subject position.
    ctx.canvas.apply(canvasMeta.id, [{
      op: 'update_node',
      nodeId,
      patch: { nodeType: 'image_generation', selectedOutput: { taskId: initialTaskId, index: 0 } },
    }], personOrigin)

    const agentOrigin = { author: 'agent', sessionId: 'sess-1', callId: 'call-crop-1' } as const
    const agentCrop = await ctx.canvas.cropImage?.({
      canvasId: canvasMeta.id,
      nodeId,
      aspect: '4:3',
      position: 'left',
    }, agentOrigin)
    assert.isDefined(agentCrop)

    expect(agentCrop.sourceMediaId).toBe(imported.id)
    expect(agentCrop.rect).toEqual({ x: 0, y: 0, width: 120, height: 90 })
    expect(agentCrop.versionNumber).toBe(3)
    expect(ctx.canvas.canUndoAgentCall(canvasMeta.id, 'call-crop-1', agentCrop.seq)).toBe('available')
    expect(ctx.canvas.undoAgentCall(canvasMeta.id, 'call-crop-1', agentCrop.seq)).toBe('undone')

    const afterAgentUndo = ctx.canvas.read(canvasMeta.id).nodes.find(item => item.id === nodeId)
    assert(afterAgentUndo?.data.nodeType === 'image_generation')
    expect(afterAgentUndo.data.mediaView.versions).toHaveLength(2)
    expect(ctx.canvas.redoAgentCall(canvasMeta.id, 'call-crop-1', agentCrop.seq)).toBe('available')
  })

  it.each(['person', 'agent'] as const)('keeps %s crops that reuse a library upload through removal, GC and version changes', async author => {
    const { ctx, env, imagePath, projectId, canvasMeta, nodeId, personOrigin, initialTaskId } = await createGenerationFixture()
    const canvasId = canvasMeta.id
    const store = ctx.mediaStore
    assert(store instanceof Store)
    const gc = new MediaGc(store, { trashed: vi.fn(), purged: vi.fn(), failed: vi.fn() })
    const collect = async () => {
      const afterRetention = Date.now() + store.config.unreferencedRetentionMs + 1
      const clock = vi.spyOn(Date, 'now').mockReturnValue(afterRetention)
      try {
        await gc.batch()
      } finally {
        clock.mockRestore()
      }
    }

    const rect = { x: 10, y: 5, width: 80, height: 80 }
    const outputPath = join(env.home, 'upload.png')
    await executeImageEdit({ kind: 'crop', inputPath: imagePath, outputPath, rect, timeoutSeconds: 10 })
    const upload = await store.importFile(outputPath, {
      purpose: 'upload', owner: { kind: 'library_upload', id: projectId, role: 'upload.png' },
    })
    const origin = author === 'person' ? personOrigin : { author, sessionId: 'sess-1', callId: 'crop-1' } as const
    const result = await ctx.canvas.cropImage?.({ canvasId, nodeId, rect }, origin)
    expect(result?.mediaId).toBe(upload.id)
    const entry = store.list({ projectId }).items.find(item => item.id === upload.id)
    assert.isDefined(entry)
    store.removeFromLibrary([entry])
    expect(store.projectAccess(projectId, upload.id)).toBe(true)

    ctx.canvas.undo(canvasId, origin)
    expect(store.projectAccess(projectId, upload.id)).toBe(false)
    await collect()
    expect(store.get(upload.id)).toBeUndefined()
    ctx.canvas.redo(canvasId, origin)
    expect(store.projectAccess(projectId, upload.id)).toBe(true)
    expect(store.get(upload.id)?.status).toBe('ready')

    const node = ctx.canvas.read(canvasId).nodes.find(item => item.id === nodeId)
    assert(node?.data.nodeType === 'image_generation')
    const crop = node.data.mediaView.versions[1]
    assert.isDefined(crop)
    const select = (taskId: GenTaskId) => ctx.canvas.apply(canvasId, [{
      op: 'update_node', nodeId, patch: { nodeType: 'image_generation', selectedOutput: { taskId, index: 0 } },
    }], personOrigin)
    select(initialTaskId)
    await collect()
    expect(store.projectAccess(projectId, upload.id)).toBe(true)
    expect(store.get(upload.id)?.status).toBe('ready')
    select(crop.taskId)
    ctx.canvasYjs.compact(canvasId)
    const reopened = new canvasYjs.CanvasYjsProviderService(env.database, canvasConfig)
    try {
      expect(reopened.read(canvasId).nodes[0]?.data).toMatchObject({
        mediaView: { selected: { taskId: crop.taskId, index: 0 }, versions: [expect.anything(), { mediaIds: [upload.id] }] },
      })
    } finally {
      reopened.dispose()
    }
  })

  it('releases only the undone version when two crops share the same bytes', async () => {
    const { ctx, env, canvasMeta, nodeId, imported, personOrigin } = await createGenerationFixture()
    const request = { canvasId: canvasMeta.id, nodeId, sourceMediaId: imported.id, aspect: '1:1' } as const
    const first = await ctx.canvas.cropImage?.(request, personOrigin)
    assert.isDefined(first)
    const owners = () => env.database.read(db => db.all(
      "SELECT owner_id FROM media_refs WHERE media_id=? AND owner_kind='canvas_node' AND deleted_at IS NULL",
      [first.mediaId],
    ))
    const original = owners()
    expect(original).toHaveLength(1)
    const second = await ctx.canvas.cropImage?.(request, personOrigin)
    expect(second?.mediaId).toBe(first.mediaId)
    expect(owners()).toHaveLength(2)
    ctx.canvas.undo(canvasMeta.id, personOrigin)
    expect(owners()).toEqual(original)
    ctx.canvas.redo(canvasMeta.id, personOrigin)
    expect(owners()).toHaveLength(2)
  })

  it('appends uploadHistory versions on local_upload image nodes and supports creating an adjacent image node', async () => {
    const { ctx, imported } = await createCanvasCropFixture()
    const canvasMeta = ctx.canvas.create({ title: '上传裁切画布' })
    const origin = { author: 'person', clientId: 'client-upload' } as const

    const { created } = ctx.canvas.apply(canvasMeta.id, [{
      op: 'add_node',
      tempId: 'up',
      frame: { position: { x: 100, y: 200 } },
      node: {
        nodeType: 'local_upload',
        title: '参考原图',
        media: {
          mediaObjectId: imported.id,
          kind: 'image',
          mimeType: 'image/png',
          name: 'reference.png',
          width: 160,
          height: 90,
        },
      },
    }], origin)
    const uploadNodeId = created.up
    assert.isDefined(uploadNodeId)
    const first = await ctx.canvas.cropImage?.({
      canvasId: canvasMeta.id,
      nodeId: uploadNodeId,
      aspect: '1:1',
    }, origin)
    assert.isDefined(first)
    expect(first.createdNode).toBe(true)
    const nodes = ctx.canvas.read(canvasMeta.id).nodes
    const siblingImage = nodes.find(item => item.id === first.nodeId)
    assert(siblingImage?.data.nodeType === 'local_upload' && siblingImage.data.media)
    expect(siblingImage.data.media.mediaObjectId).toBe(first.mediaId)
    const original = nodes.find(item => item.id === uploadNodeId)
    assert(original?.data.nodeType === 'local_upload')
    expect(original.data.media?.mediaObjectId).toBe(imported.id)
    expect(original.data.uploadHistory).toBeUndefined()
    ctx.canvas.undo(canvasMeta.id, origin)
    expect(ctx.canvas.read(canvasMeta.id).nodes).toHaveLength(1)

    ctx.canvas.apply(canvasMeta.id, [{
      op: 'update_node',
      nodeId: uploadNodeId,
      patch: { nodeType: 'local_upload', media: siblingImage.data.media },
    }], origin)
    const cropped = await ctx.canvas.cropImage?.({
      canvasId: canvasMeta.id,
      nodeId: uploadNodeId,
      aspect: '1:1',
      position: 'center',
    }, origin)
    assert.isDefined(cropped)

    expect(cropped.nodeId).toBe(uploadNodeId)
    expect(cropped.versionNumber).toBe(3)
    expect(cropped.width).toBe(90)
    expect(cropped.height).toBe(90)
    const updatedUpload = ctx.canvas.read(canvasMeta.id).nodes.find(item => item.id === uploadNodeId)
    assert(updatedUpload?.data.nodeType === 'local_upload')
    expect(updatedUpload.data.media?.mediaObjectId).toBe(cropped.mediaId)
    expect(updatedUpload.data.uploadHistory?.versions).toHaveLength(3)
    expect(updatedUpload.data.uploadHistory?.selected).toBe(2)

    // Switch back to original upload v1 via standard update_node selectedUpload: 0.
    ctx.canvas.apply(canvasMeta.id, [{
      op: 'update_node',
      nodeId: uploadNodeId,
      patch: { nodeType: 'local_upload', selectedUpload: 0 },
    }], origin)
    const switchedBack = ctx.canvas.read(canvasMeta.id).nodes.find(item => item.id === uploadNodeId)
    assert(switchedBack?.data.nodeType === 'local_upload')
    expect(switchedBack.data.media?.mediaObjectId).toBe(imported.id)

    // Creating an adjacent sibling node places it to the right and undoes in one step.
    const adjacent = await ctx.canvas.cropImage?.({
      canvasId: canvasMeta.id,
      nodeId: uploadNodeId,
      rect: { x: 0, y: 0, width: 64, height: 64 },
      asNewNode: true,
    }, origin)
    assert.isDefined(adjacent)
    expect(adjacent.createdNode).toBe(true)
    expect(adjacent.nodeId).not.toBe(uploadNodeId)
    const sibling = ctx.canvas.read(canvasMeta.id).nodes.find(item => item.id === adjacent.nodeId)
    assert(sibling?.data.nodeType === 'local_upload')
    expect(sibling.frame.position).toEqual({ x: 100 + 390 + 60, y: 200 })

    ctx.canvas.undo(canvasMeta.id, origin)
    expect(ctx.canvas.read(canvasMeta.id).nodes.some(item => item.id === adjacent.nodeId)).toBe(false)

    // Rejects non-image nodes cleanly.
    const textAdded = ctx.canvas.apply(canvasMeta.id, [{
      op: 'add_node',
      tempId: 'txt',
      node: { nodeType: 'text', title: '说明', text: '文本内容' },
    }], origin)
    assert.isDefined(textAdded.created.txt)
    await expect(ctx.canvas.cropImage?.({
      canvasId: canvasMeta.id,
      nodeId: textAdded.created.txt,
      aspect: '1:1',
    }, origin)).rejects.toMatchObject({ code: 'HUA_CANVAS_OP_INVALID' })
  })
})

const marks = [{
  kind: 'box' as const, size: 2, color: '#ef3038' as const,
  points: [{ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.7 }],
}]

it('重新标注从原图合成，单步撤销恢复上一版，并拒绝无效与跨节点的来源', async () => {
  const { ctx, canvasMeta, nodeId, personOrigin, imported } = await createGenerationFixture()
  const input = { canvasId: canvasMeta.id, nodeId, marks }
  const saved = await ctx.canvas.annotateImage?.(input, personOrigin)
  assert.isDefined(saved)
  const nodes = ctx.canvas.read(canvasMeta.id).nodes
  const { ops, first } = pasteNodes(captureNodes(nodes, [nodeId]), nodes)
  const copyId = ctx.canvas.apply(canvasMeta.id, ops, personOrigin).created[first]
  expect(ctx.canvas.read(canvasMeta.id).nodes.find(node => node.id === copyId)?.data).toMatchObject({
    nodeType: 'image_generation', prompt: '原提示词', mediaView: { versions: [] },
  })
  ctx.canvas.undo(canvasMeta.id, personOrigin)
  const edited = await ctx.canvas.annotateImage?.({ ...input, sourceMediaId: saved.mediaId, marks: [{ ...marks[0]!, size: 3 }] }, personOrigin)
  assert.isDefined(edited)
  expect(edited).toMatchObject({ versionNumber: 3, width: 160, height: 90, sourceMediaId: imported.id })
  expect(ctx.mediaDerive.imageLineage(edited.mediaId)?.sourceMediaIds).toEqual([imported.id])
  ctx.canvas.undo(canvasMeta.id, personOrigin)
  const data = ctx.canvas.read(canvasMeta.id).nodes[0]?.data
  assert(data?.nodeType === 'image_generation')
  expect(data.mediaView.versions.at(-1)).toMatchObject({
    annotation: { original: imported.id, marks }, mediaIds: [saved.mediaId],
  })
  for (const extra of [{ marks: [] }, { sourceMediaId: edited.mediaId }]) {
    await expect(ctx.canvas.annotateImage?.({ ...input, ...extra }, personOrigin)).rejects.toMatchObject({ code: 'HUA_CANVAS_OP_INVALID' })
  }
})

it('首次上传标注就在原节点追加版本，切换后保留标注', async () => {
  const { ctx, imported } = await createCanvasCropFixture()
  const { id: canvasId } = ctx.canvas.create({ title: '上传标注' })
  const origin = { author: 'person', clientId: 'upload' } as const
  const { created } = ctx.canvas.apply(canvasId, [{
    op: 'add_node', tempId: 'up', node: { nodeType: 'local_upload', title: '参考图',
      media: { mediaObjectId: imported.id, kind: 'image', mimeType: 'image/png' } },
  }], origin)
  const nodeId = created.up
  assert.isDefined(nodeId)
  const saved = await ctx.canvas.annotateImage?.({ canvasId, nodeId, marks }, origin)
  assert.isDefined(saved)
  expect(saved).toMatchObject({ nodeId, versionNumber: 2 })
  expect(ctx.canvas.read(canvasId).nodes).toHaveLength(1)
  function copySelection() {
    const { nodes } = ctx.canvas.read(canvasId)
    const { ops, first } = pasteNodes(captureNodes(nodes, [nodeId!]), nodes)
    const copy = ctx.canvas.apply(canvasId, ops, origin).created[first]
    expect(ctx.canvas.read(canvasId).nodes.find(node => node.id === copy)?.data).toEqual({
      nodeType: 'local_upload', title: '参考图', media: { mediaObjectId: imported.id, kind: 'image', mimeType: 'image/png' },
    })
  }
  copySelection()
  for (const selectedUpload of [0, 1]) {
    ctx.canvas.apply(canvasId, [{ op: 'update_node', nodeId, patch: { nodeType: 'local_upload', selectedUpload } }], origin)
  }
  expect(ctx.canvas.read(canvasId).nodes[0]?.data).toMatchObject({
    media: { mediaObjectId: saved.mediaId },
    uploadHistory: { useAnnotated: true, annotations: [{ original: imported.id, index: 1, marks }] },
  })
  copySelection()
})

describe('CanvasService.collageImages', () => {
  it('avoids cards added during rendering and keeps the first collage when undoing a repeat or rebuild', async () => {
    const { ctx, imported, env } = await createCanvasCropFixture()
    const { id } = ctx.canvas.create({ title: '拼图' })
    const person = { author: 'person', clientId: 'editor' } as const
    const agent = { author: 'agent', sessionId: 'session', callId: 'collage' } as const
    const media = { kind: 'image', mediaObjectId: imported.id, mimeType: imported.mime, width: 160, height: 90 } as const
    const { created } = ctx.canvas.apply(id, ['星潮.v2.PNG', '星潮.v2.png'].map((name, i) => ({
      op: 'add_node', tempId: String(i), frame: { position: { x: i * 500, y: 30 } },
      node: { nodeType: 'local_upload', title: '来源', media: { ...media, name } },
    })), person)
    const [first, second] = [created[0], created[1]]
    assert(first && second)
    const input = { canvasId: id, nodeIds: [first, second], layout: 'horizontal', gap: 16, showNames: true, background: 'transparent' } as const
    expect(await ctx.canvas.collageImages?.({ ...input, preview: true }, person)).toMatchObject({
      status: 'preview', plan: { tiles: [{ caption: '星潮.v2' }, { caption: '星潮.v2' }] },
    })
    const rendering = ctx.canvas.collageImages?.(input, agent)
    ctx.canvas.apply(id, [{
      op: 'add_node', tempId: 'busy', frame: { position: { x: 950, y: 30 }, size: { width: 540, height: 410 } },
      node: { nodeType: 'text', title: '已有卡片', text: '占位' },
    }], person)
    const original = ctx.canvas.read(id).nodes
    const result = await rendering
    assert(result?.status === 'created')
    const old = ctx.canvas.read(id).nodes.find(node => node.id === result.nodeId)
    assert(old)
    expect(ctx.canvas.read(id).nodes.filter(node => node.id !== result.nodeId)).toEqual(original)
    const size = nodeSize(old.data)
    const position = old.frame.position
    const avoidsBlocker = ({ x, y }: typeof position) =>
      x + size.w <= 950 || x >= 1490 || y + size.h <= 30 || y >= 440
    const expectSeparate = (nodeId: typeof old.id) => {
      const next = ctx.canvas.read(id).nodes.find(node => node.id === nodeId)
      assert(next)
      const { x, y } = next.frame.position
      expect(avoidsBlocker({ x, y })).toBe(true)
      expect(Math.abs(position.x - x) >= size.w || Math.abs(position.y - y) >= size.h).toBe(true)
    }
    expect(avoidsBlocker(position)).toBe(true)
    const repeat = await ctx.canvas.collageImages?.(input, { ...agent, callId: 'repeat' })
    assert(repeat?.status === 'created')
    expect(repeat.mediaId).toBe(result.mediaId)
    expectSeparate(repeat.nodeId)
    expect(ctx.canvas.undoAgentCall(id, 'repeat', repeat.seq)).toBe('undone')
    expect(ctx.canvas.read(id).nodes).toEqual([...original, old])

    const path = join(env.home, 'new.png')
    await writeFile(path, makeSolidPng(160, 90, [220, 120, 40]))
    const replacement = await ctx.mediaStore.importFile(path, { purpose: 'upload' })
    ctx.canvas.apply(id, [{
      op: 'update_node', nodeId: first,
      patch: { nodeType: 'local_upload', media: { ...media, mediaObjectId: replacement.id, name: '新图.webp' } },
    }], person)
    const before = ctx.canvas.read(id).nodes
    const rebuilt = await ctx.canvas.collageImages?.(input, person)
    assert(rebuilt?.status === 'created')
    expect(rebuilt.mediaId).not.toBe(result.mediaId)
    const after = ctx.canvas.read(id).nodes
    expect(after.filter(node => node.id !== rebuilt.nodeId)).toEqual(before)
    expectSeparate(rebuilt.nodeId)
    ctx.canvas.undo(id, person)
    expect(ctx.canvas.read(id).nodes).toEqual(before)
  })

  it('previews without writing and keeps the ordered originals through undo, redo and restart', async () => {
    const { ctx, canvasMeta: { id }, env, nodeId, imported, personOrigin, projectId } = await createGenerationFixture()
    const { created } = ctx.canvas.apply(id, [{
      op: 'add_node', tempId: 'photo', frame: { position: { x: 900, y: 0 } },
      node: { nodeType: 'local_upload', title: '镜头 1', media: {
        mediaObjectId: imported.id, kind: 'image', mimeType: imported.mime,
      } },
    }], personOrigin)
    const photo = created.photo
    assert.isDefined(photo)
    const input = { canvasId: id, nodeIds: [photo, nodeId], layout: 'grid', gap: 8, showNames: false, background: 'transparent' } as const
    const before = ctx.canvas.read(id)
    expect(await ctx.canvas.collageImages?.({ ...input, preview: true }, personOrigin)).toMatchObject({
      status: 'preview', plan: { width: 328, height: 90 },
    })
    await expect(ctx.canvas.collageImages?.({ ...input, nodeIds: [photo, photo] }, personOrigin)).rejects.toThrow()
    expect(ctx.canvas.read(id)).toEqual(before)
    const result = await ctx.canvas.collageImages?.(input, personOrigin)
    assert(result?.status === 'created')
    expect(ctx.mediaStore.projectAccess(projectId, result.mediaId)).toBe(true)
    expect(ctx.mediaDerive.imageLineage(result.mediaId, result.nodeId)).toMatchObject({
      kind: 'collage', params: { sourceNodeIds: input.nodeIds }, sourceMediaIds: [imported.id, imported.id],
    })
    ctx.canvas.undo(id, personOrigin)
    expect(ctx.canvas.read(id).nodes).toEqual(before.nodes)
    ctx.canvas.redo(id, personOrigin)
    ctx.canvasYjs.compact(id)
    const reopened = new canvasYjs.CanvasYjsProviderService(env.database, canvasConfig)
    try {
      expect(reopened.read(id).nodes.find(node => node.id === result.nodeId)).toMatchObject({
        frame: { position: { x: 1402 } }, data: { media: { mediaObjectId: result.mediaId, width: 328, height: 90 } },
      })
    } finally {
      reopened.dispose()
    }
    const request = { ...input, sourceMediaIds: [imported.id, imported.id] }
    const rendering = ctx.canvas.collageImages?.(request, personOrigin)
    ctx.canvas.apply(id, [{ op: 'remove_node', nodeId: photo }], personOrigin)
    await expect(rendering).rejects.toThrow()
    expect(ctx.canvas.read(id).nodes).toHaveLength(2)
  })
})
