import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { newGenTaskId, newProjectId } from '@hua/ids'
import * as mediaStorePlugin from '@hua/media-store'
import { createTestEnvironment } from '@hua/test-support'
import { assert, describe, expect, it, onTestFinished } from 'vitest'
import * as canvasYjs from '../src/index.ts'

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
  return { ctx, env, imported }
}

describe('CanvasService.cropImage', () => {
  it('appends and selects a cropped version on image_generation nodes, grants project access, and supports person and agent single-step undo/redo', async () => {
    const { ctx, imported } = await createCanvasCropFixture()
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
