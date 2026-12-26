import { describe, expect, it } from 'vitest'
import { newDocumentId } from '@hua/documents'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import { routeCanvasCard } from '../src/client/router.ts'

const canvasId = newCanvasId()
const nodeId = newNodeId()
const taskId = newGenTaskId()
const mediaId = newMediaObjectId()
const node = { id: nodeId, type: 'text', title: 'Draft' }
const common = { canvasId, seq: 2, version: 1 }

describe('routeCanvasCard', () => {
  it('replays a composition card from recorded metadata without querying task services', () => {
    const meta = {
      schema: 'hua.compose.final-cut.v1' as const,
      version: 1 as const,
      taskId: newCanvasId(),
      jobId: 'job-compose-1',
      status: 'succeeded' as const,
      statusVersion: 4,
      durationMs: 8_000,
      shotCount: 2,
      outputSize: '1920x1080' as const,
      progress: { stage: 'import', completed: 2, total: 2 },
      outputMediaId: mediaId,
      summary: '合成完成。',
    }
    expect(routeCanvasCard('compose_final_cut', meta)).toEqual(meta)
    expect(routeCanvasCard('compose_final_cut', { presentationMeta: meta })).toEqual(meta)
    expect(routeCanvasCard('compose_final_cut', { ...meta, status: 'unknown' })).toBeNull()
    expect(routeCanvasCard('compose_final_cut', { ...meta, taskId: 'invalid' })).toBeNull()
    expect(routeCanvasCard('compose_final_cut', { ...meta, progress: { ...meta.progress, completed: -1 } })).toBeNull()
    expect(routeCanvasCard('compose_final_cut', { ...meta, outputMediaId: 'invalid' })).toBeNull()
    expect(routeCanvasCard('compose_status', meta)).toBeNull()
    expect(routeCanvasCard('compose_final_cut', { ...meta, version: 2 })).toBeNull()
    expect(routeCanvasCard('compose_final_cut', { ...meta, outputMediaId: undefined })).toBeNull()
    expect(routeCanvasCard('compose_final_cut', { ...meta, status: 'queued' })).toBeNull()
    expect(routeCanvasCard('compose_final_cut', { ...meta, status: ['running'], outputMediaId: undefined })).toBeNull()
  })

  it.each([
    ['canvas_add_nodes', { ...common, schema: 'hua.canvas.nodes-added.v1', nodes: [{ ...node, summary: 'Notes' }] }],
    ['canvas_update_node', { ...common, schema: 'hua.canvas.node-updated.v1', nodeId, fields: ['title'] }],
    ['canvas_read', {
      ...common, schema: 'hua.canvas.read.v1', depth: 'summary', offset: 0, limit: 50,
      returnedNodes: 1, totalNodes: 1, nodes: [node],
    }],
  ] as const)('checks the recorded schema, version and fields of %s', (tool, meta) => {
    expect(routeCanvasCard(tool, meta)).toEqual(meta)
    expect(routeCanvasCard(tool, { presentationMeta: meta })).toEqual(meta)
    expect(routeCanvasCard(tool, { ...meta, version: 2 })).toBeNull()
    expect(routeCanvasCard(tool, { ...meta, schema: 'hua.canvas.unknown.v1' })).toBeNull()
    expect(routeCanvasCard(tool, { ...meta, seq: '2' })).toBeNull()
    expect(routeCanvasCard(tool, { ...common, schema: meta.schema })).toBeNull()
    expect(routeCanvasCard('other', meta)).toBeNull()
    expect(routeCanvasCard(tool === 'canvas_read' ? 'canvas_add_nodes' : 'canvas_read', meta)).toBeNull()
    for (const invalid of ['{"schema":', null, [], true, 1, { presentationMeta: '{' }]) {
      expect(routeCanvasCard(tool, invalid)).toBeNull()
    }
  })

  it('validates hua.generate-image.v1 schema, version, fields and optional metadata', () => {
    const meta = {
      schema: 'hua.generate-image.v1' as const,
      version: 1 as const,
      taskId,
      jobId: 'job-1',
      canvasId,
      nodeId,
      status: 'queued' as const,
      modelName: 'GPT Image 1',
      estimate: { amount: 0.25, currency: 'USD' },
      mediaIds: [mediaId],
    }
    expect(routeCanvasCard('generate_image', meta)).toEqual(meta)
    expect(routeCanvasCard('generate_image', { presentationMeta: meta })).toEqual(meta)
    expect(routeCanvasCard('generate_image', {
      ...meta,
      status: 'failed',
      statusVersion: 3,
      source: 'cloud',
      errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
    })).toEqual({
      ...meta,
      status: 'failed',
      statusVersion: 3,
      source: 'cloud',
      errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
    })
    expect(routeCanvasCard('generate_image', { ...meta, version: 2 })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, schema: 'hua.generate-image.v2' })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, status: 'bogus' })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, taskId: 'not-a-uuid' })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, jobId: '   ' })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, modelName: '' })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, estimate: { amount: -1, currency: 'USD' } })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, estimate: { amount: 0.1, currency: '' } })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, mediaIds: ['not-a-uuid'] })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, statusVersion: -1 })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, source: 'other' })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, errorCode: '' })).toBeNull()
    expect(routeCanvasCard('canvas_add_nodes', meta)).toBeNull()
    for (const invalid of ['{"schema":', null, [], true, 1, { presentationMeta: '{' }]) {
      expect(routeCanvasCard('generate_image', invalid)).toBeNull()
    }
  })

  it('validates hua.asset.changed.v1 for asset_upsert and asset_attach_image', () => {
    const upsert = {
      schema: 'hua.asset.changed.v1' as const,
      version: 1 as const,
      action: 'upsert' as const,
      ref: '@char_lin',
      name: 'Lin',
      type: 'character' as const,
    }
    const attach = {
      schema: 'hua.asset.changed.v1' as const,
      version: 1 as const,
      action: 'attach_image' as const,
      ref: '@img_lin_1',
      assetRef: '@char_lin',
      mediaId,
    }
    expect(routeCanvasCard('asset_upsert', upsert)).toEqual(upsert)
    expect(routeCanvasCard('asset_upsert', { presentationMeta: upsert })).toEqual(upsert)
    expect(routeCanvasCard('asset_attach_image', attach)).toEqual(attach)
    expect(routeCanvasCard('asset_attach_image', { presentationMeta: attach })).toEqual(attach)
    expect(routeCanvasCard('asset_upsert', attach)).toBeNull()
    expect(routeCanvasCard('asset_attach_image', upsert)).toBeNull()
    expect(routeCanvasCard('asset_upsert', { ...upsert, version: 2 })).toBeNull()
    expect(routeCanvasCard('asset_upsert', { ...upsert, schema: 'hua.asset.changed.v2' })).toBeNull()
    expect(routeCanvasCard('asset_upsert', { ...upsert, type: 'vehicle' })).toBeNull()
    expect(routeCanvasCard('asset_upsert', { ...upsert, name: '   ' })).toBeNull()
    expect(routeCanvasCard('asset_upsert', { ...upsert, ref: '' })).toBeNull()
    expect(routeCanvasCard('asset_upsert', { ...upsert, mediaId: 'not-a-uuid' })).toBeNull()
    expect(routeCanvasCard('asset_attach_image', { ...attach, version: 2 })).toBeNull()
    expect(routeCanvasCard('asset_attach_image', { ...attach, assetRef: '' })).toBeNull()
    expect(routeCanvasCard('asset_attach_image', { ...attach, mediaId: 'not-a-uuid' })).toBeNull()
    expect(routeCanvasCard('canvas_add_nodes', upsert)).toBeNull()
    for (const invalid of ['{"schema":', null, [], true, 1, { presentationMeta: '{' }]) {
      expect(routeCanvasCard('asset_upsert', invalid)).toBeNull()
      expect(routeCanvasCard('asset_attach_image', invalid)).toBeNull()
    }
  })

  it('validates hua.document.changed.v1 for doc_create and doc_save', () => {
    const documentId = newDocumentId()
    const upstreamId = newDocumentId()
    const created = {
      schema: 'hua.document.changed.v1' as const,
      version: 1 as const,
      action: 'created' as const,
      documentId,
      documentVersion: 1,
      basisRefs: [],
    }
    const saved = {
      schema: 'hua.document.changed.v1' as const,
      version: 1 as const,
      action: 'saved' as const,
      documentId,
      documentVersion: 3,
      basisRefs: [{ documentId: upstreamId, version: 2 }],
    }
    expect(routeCanvasCard('doc_create', created)).toEqual(created)
    expect(routeCanvasCard('doc_create', { presentationMeta: created })).toEqual(created)
    expect(routeCanvasCard('doc_save', saved)).toEqual(saved)
    expect(routeCanvasCard('doc_save', { presentationMeta: saved })).toEqual(saved)
    expect(routeCanvasCard('doc_create', saved)).toBeNull()
    expect(routeCanvasCard('doc_save', created)).toBeNull()
    expect(routeCanvasCard('doc_create', { ...created, version: 2 })).toBeNull()
    expect(routeCanvasCard('doc_save', { ...saved, schema: 'hua.document.changed.v2' })).toBeNull()
    expect(routeCanvasCard('doc_save', { ...saved, documentId: 'not-a-uuid' })).toBeNull()
    expect(routeCanvasCard('doc_save', { ...saved, documentVersion: 0 })).toBeNull()
    expect(routeCanvasCard('doc_save', { ...saved, basisRefs: [{ documentId: 'bad', version: 1 }] })).toBeNull()
    expect(routeCanvasCard('doc_save', { ...saved, basisRefs: [{ documentId: upstreamId, version: 0 }] })).toBeNull()
    expect(routeCanvasCard('doc_create', { ...created, kind: 'unknown' })).toBeNull()
    expect(routeCanvasCard('doc_create', { ...created, title: '  ' })).toBeNull()
    expect(routeCanvasCard('canvas_add_nodes', created)).toBeNull()
    for (const invalid of ['{"schema":', null, [], true, 1, { presentationMeta: '{' }]) {
      expect(routeCanvasCard('doc_create', invalid)).toBeNull()
      expect(routeCanvasCard('doc_save', invalid)).toBeNull()
    }
  })

  it('validates hua.generate-video.v1 metadata and rejects malformed or mismatched payloads', () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const taskId = newGenTaskId()
    const mediaId = newMediaObjectId()
    const valid = {
      schema: 'hua.generate-video.v1' as const,
      version: 1 as const,
      taskId,
      jobId: 'job-video-1',
      canvasId,
      nodeId,
      status: 'running' as const,
      modelName: 'Seedance 1.0',
      estimate: { amount: 2.5, currency: 'CNY' },
      mediaIds: [mediaId],
      statusVersion: 2,
      source: 'cloud' as const,
    }
    expect(routeCanvasCard('generate_video', valid)).toEqual(valid)
    expect(routeCanvasCard('generate_video', { presentationMeta: valid })).toEqual(valid)
    expect(routeCanvasCard('generate_image', valid)).toBeNull()
    expect(routeCanvasCard('generate_video', { ...valid, schema: 'hua.generate-image.v1' })).toBeNull()
    expect(routeCanvasCard('generate_video', { ...valid, version: 2 })).toBeNull()
    expect(routeCanvasCard('generate_video', { ...valid, taskId: 'bad-id' })).toBeNull()
    expect(routeCanvasCard('generate_video', { ...valid, estimate: { amount: -1, currency: 'CNY' } })).toBeNull()
    expect(routeCanvasCard('generate_video', { ...valid, mediaIds: ['bad-media'] })).toBeNull()
    expect(routeCanvasCard('generate_video', { ...valid, source: 'unknown' })).toBeNull()
    for (const invalid of ['{"schema":', null, [], true, 1, { presentationMeta: '{' }]) {
      expect(routeCanvasCard('generate_video', invalid)).toBeNull()
    }
  })

  it('validates hua.flow.run.v1 metadata for nodeId or groupId targets and rejects invalid payloads', () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const groupId = newNodeId()
    const runId = '01a28300-0000-7000-8000-000000000001'
    const nodeRun = {
      schema: 'hua.flow.run.v1' as const,
      version: 1 as const,
      runId,
      jobId: 'job-flow-1',
      canvasId,
      nodeId,
      status: 'running' as const,
      nodeCount: 1,
      estimate: { amount: 0.5, currency: 'USD' },
    }
    const groupRun = {
      schema: 'hua.flow.run.v1' as const,
      version: 1 as const,
      runId,
      jobId: 'job-flow-2',
      canvasId,
      groupId,
      status: 'succeeded' as const,
      nodeCount: 3,
      estimate: { amount: 1.5, currency: 'CNY' },
      updatedAt: 1000,
    }
    expect(routeCanvasCard('flow_run', nodeRun)).toEqual(nodeRun)
    expect(routeCanvasCard('flow_run', { presentationMeta: groupRun })).toEqual(groupRun)
    expect(routeCanvasCard('generate_video', nodeRun)).toBeNull()
    expect(routeCanvasCard('flow_run', { ...nodeRun, groupId })).toBeNull()
    const { nodeId: _dropped, ...withoutTarget } = nodeRun
    expect(routeCanvasCard('flow_run', withoutTarget)).toBeNull()
    expect(routeCanvasCard('flow_run', { ...nodeRun, runId: 'not-a-uuid' })).toBeNull()
    expect(routeCanvasCard('flow_run', { ...nodeRun, nodeCount: 0 })).toBeNull()
    expect(routeCanvasCard('flow_run', { ...nodeRun, status: 'queued' })).toBeNull()
    expect(routeCanvasCard('flow_run', { ...nodeRun, version: 2 })).toBeNull()
    expect(routeCanvasCard('flow_run', { ...nodeRun, estimate: { amount: Number.NaN, currency: 'USD' } })).toBeNull()
    expect(routeCanvasCard('flow_run', { ...nodeRun, updatedAt: -1 })).toBeNull()
    for (const invalid of ['{"schema":', null, [], true, 1, { presentationMeta: '{' }]) {
      expect(routeCanvasCard('flow_run', invalid)).toBeNull()
    }
  })
})

it('accepts the built-in method for reading but not as a published method', () => {
  const read = { schema: 'hua.playbook.v1', version: 1, tool: 'playbook_read', status: 'method', methodId: 'builtin', items: [] }
  expect(routeCanvasCard(read.tool, read)).toEqual(read)
  expect(routeCanvasCard(read.tool, { ...read, methodId: 'missing' })).toBeNull()
  expect(routeCanvasCard('playbook_publish', { ...read, tool: 'playbook_publish' })).toBeNull()
})

it('only routes matching workbench receipts and rejects incomplete versions or actions', () => {
  const receipt = {
    schema: 'hua.playbook.v1', version: 1, tool: 'playbook_handoff', scriptId: newCanvasId(),
    status: 'handoff', position: { stageId: 'outline', stepId: 'draft', episode: null },
    document: { documentId: newDocumentId(), version: 2 },
  }
  expect(routeCanvasCard(receipt.tool, { presentationMeta: receipt })).toEqual(receipt)
  expect(routeCanvasCard('playbook_read', receipt)).toBeNull()
  const scope = { kind: 'canvas', id: canvasId }
  const bound = { ...receipt, canvasId, scope }
  expect(routeCanvasCard(receipt.tool, bound)).toEqual(bound)
  for (const patch of [{ canvasId: newCanvasId() }, { canvasId: undefined }, { scope: undefined }]) {
    expect(routeCanvasCard(receipt.tool, { ...bound, ...patch })).toBeNull()
  }
  for (const patch of [{ version: 2 }, { status: 'adopted' }, { document: undefined }, { scriptId: 'x' }, { status: 'stale' }]) {
    expect(routeCanvasCard(receipt.tool, { ...receipt, ...patch })).toBeNull()
  }
})
