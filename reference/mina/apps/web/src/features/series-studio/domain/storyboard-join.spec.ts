import { describe, expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { bindShot, type ShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'

import { NO_IMAGE_MEDIA, shotTextDigest } from '@mina/contracts/modules/series/shot-compile-inputs'
import { nodeInputDigest } from '../../workflow-canvas/media/output-stale'
import { joinStoryboardShots, markContinuedFromEarlierVersion, markWaitingContinuations, storyboardExportItems, unplannedShotIds, type ShotRow } from './storyboard-join'

const storyboard = [
  '#shot 1 [sh_a1b2]',
  'duration: 12s',
  '---',
  'Cliff edge. @char_hero looks down.',
  '',
  '#shot 2 [sh_c3d4]',
  'duration: 15s',
  '---',
  'The beach below.',
].join('\n')

const videoNode = (id: string, shotId: string): WorkflowCanvasNode => ({
  data: {
    config: { origin: { kind: 'shot', documentId: 'doc_1', shotId } },
    mediaSlots: {},
    nodeType: 'video_generation',
    title: 'Shot',
  },
  id,
  position: { x: 0, y: 0 },
  type: 'video_generation',
})

const groupNode = (id: string, shotId: string): WorkflowCanvasNode => ({
  data: {
    config: { origin: { kind: 'shot', documentId: 'doc_1', shotId } },
    nodeType: 'flow_group',
    title: 'Shot group',
  },
  id,
  position: { x: 0, y: 0 },
  type: 'flow_group',
})

/** Binds the first video per origin shot, and a flow group with the same origin as its group. */
const bindingsFor = (nodes: readonly WorkflowCanvasNode[]): ShotBindings => {
  let bindings: ShotBindings = {}
  for (const node of nodes) {
    if (node.data.nodeType !== 'video_generation' || !node.data.config.origin) continue
    const { documentId, shotId } = node.data.config.origin
    if (bindings[`${documentId}:${shotId}`]) continue
    const group = nodes.find((entry) => entry.data.nodeType === 'flow_group' && entry.data.config.origin?.documentId === documentId
      && entry.data.config.origin.shotId === shotId)
    bindings = bindShot(bindings, { documentId, shotId }, { video: node.id, ...(group ? { group: group.id } : {}) })
  }
  return bindings
}

const join = (input: Omit<Parameters<typeof joinStoryboardShots>[0], 'shotBindings'> & { shotBindings?: ShotBindings }) =>
  joinStoryboardShots({ ...input, shotBindings: input.shotBindings ?? bindingsFor(input.nodes) })

describe('joinStoryboardShots', () => {
  test('marks only the shot whose own text changed since compiling as outdated', () => {
    const compiled = (id: string, shotId: string, body: string, seconds: number): WorkflowCanvasNode => {
      const node = videoNode(id, shotId)
      if (node.data.nodeType === 'video_generation') node.data.config = { ...node.data.config,
        planItemRef: { identityKey: `shot:${shotId}`, planId: 'plan_1', compileInputs: { shot: shotTextDigest({ body, duration: { kind: 'seconds', seconds } }), refs: [] } } }
      return node
    }
    const result = join({
      documentId: 'doc_1',
      nodes: [compiled('node_1', 'sh_a1b2', 'Cliff edge. @char_hero looks down.', 12), compiled('node_2', 'sh_c3d4', 'The old beach.', 15)],
      runtimeByNodeId: {},
      storyboardText: storyboard,
    })
    expect(result.rows[0]?.outdated).toBeUndefined()
    expect(result.rows[1]?.outdated).toEqual(['shot_changed'])
  })

  test('a continued shot shows what it continues while continuity is on, and turning it off makes it outdated (design 36)', () => {
    const continued = storyboard.replace('duration: 15s', 'duration: 15s\n接续: sh_a1b2｜同一个镜头')
    const node = videoNode('node_2', 'sh_c3d4')
    if (node.data.nodeType === 'video_generation') node.data.config = { ...node.data.config,
      planItemRef: { identityKey: 'shot:sh_c3d4', planId: 'plan_1', compileInputs: { shot: shotTextDigest({ body: 'The beach below.', duration: { kind: 'seconds', seconds: 15 } }), refs: [], continues: 'sh_a1b2' } } }
    if (node.data.nodeType === 'video_generation') node.data.mediaSlots = { referenceImages: [{ id: 'slot_prev', slot: 'referenceImages', order: 0, required: true,
      source: { type: 'node_output', nodeId: 'node_1', resolve: 'current_media', selector: { resourceKind: 'image', role: 'last_frame', index: 0 } } }] }
    const first = videoNode('node_1', 'sh_a1b2')
    const on = join({ documentId: 'doc_1', nodes: [first, node], runtimeByNodeId: {}, storyboardText: continued, continuity: true })
    expect(on.rows[1]?.continues).toEqual({ shotId: 'sh_a1b2', index: 1, basis: '同一个镜头' })
    expect(on.rows[1]?.outdated).toBeUndefined()
    // Compiled to open on that frame without reading it (design 39): its image numbers are one off.
    const lone = structuredClone(node)
    if (lone.data.nodeType === 'video_generation') lone.data.mediaSlots = {}
    expect(join({ documentId: 'doc_1', nodes: [first, lone], runtimeByNodeId: {}, storyboardText: continued, continuity: true }).rows[1]?.outdated).toEqual(['continuation_unlinked'])
    const off = join({ documentId: 'doc_1', nodes: [first, node], runtimeByNodeId: {}, storyboardText: continued, continuity: false })
    expect(off.rows[1]?.continues).toBeUndefined()
    expect(off.rows[1]?.outdated).toEqual(['continuity_changed'])
  })

  test('a continuation further back says how many shots stand between; a line read as a cut says why (design 39)', () => {
    const three = `${storyboard}\n\n#shot 3 [sh_e5f6]\nduration: 5s\n接续: sh_a1b2｜回到走廊\n---\nBack in the corridor.`
    expect(join({ documentId: 'doc_1', nodes: [], runtimeByNodeId: {}, storyboardText: three, continuity: true }).rows[2]?.continues).toEqual({ shotId: 'sh_a1b2', index: 1, basis: '回到走廊', between: 1 })
    const unread = storyboard.replace('duration: 15s', 'duration: 15s\n接续: sh_zz99')
    const rows = join({ documentId: 'doc_1', nodes: [], runtimeByNodeId: {}, storyboardText: unread, continuity: true }).rows
    expect(rows[1]?.continues).toBeUndefined()
    expect(rows[1]?.continuationUnread).toEqual({ written: 'sh_zz99', reason: 'missing' })
    expect(join({ documentId: 'doc_1', nodes: [], runtimeByNodeId: {}, storyboardText: unread, continuity: false }).rows[1]?.continuationUnread).toBeUndefined()
  })

  test('a shot compiled before its asset had an image reads as outdated once the image exists', () => {
    const node = videoNode('node_1', 'sh_a1b2')
    if (node.data.nodeType === 'video_generation') node.data.config = { ...node.data.config,
      planItemRef: { identityKey: 'shot:sh_a1b2', planId: 'plan_1', compileInputs: {
        shot: shotTextDigest({ body: 'Cliff edge. @char_hero looks down.', duration: { kind: 'seconds', seconds: 12 } }),
        refs: [{ ref: 'char_hero', media: NO_IMAGE_MEDIA }] } } }
    const hero = (images: Array<{ refKey: string; mediaObjectId: string; variantId: string; isPrimary: boolean }>) =>
      [{ refKey: 'char_hero', variants: [{ id: 'v1', refKey: 'var_hero-base' }], images }]
    const base = { documentId: 'doc_1', nodes: [node], runtimeByNodeId: {}, storyboardText: storyboard }
    expect(join({ ...base, assets: hero([]) }).rows[0]?.outdated).toBeUndefined()
    expect(join({ ...base, assets: hero([{ refKey: 'img_hero', mediaObjectId: 'media_hero', variantId: 'v1', isPrimary: true }]) }).rows[0]?.outdated)
      .toEqual(['reference_changed'])
  })

  test('a shot reads as stale only when its output ran with other inputs than the node has now', () => {
    const node = videoNode('node_1', 'sh_a1b2')
    const input = { documentId: 'doc_1', nodes: [node], storyboardText: storyboard }
    const state = (runtime: Parameters<typeof join>[0]['runtimeByNodeId']) =>
      join({ ...input, runtimeByNodeId: runtime }).rows[0]?.state
    expect(state({})).toBe('not_generated')
    expect(state({ node_1: { latestTaskId: 'task_1', status: 'succeeded', inputDigests: { task_1: 'earlier-inputs' } } })).toBe('stale')
    expect(state({ node_1: { latestTaskId: 'task_1', status: 'succeeded', inputDigests: { task_1: nodeInputDigest(node) } } })).toBe('succeeded')
    // Tasks from before runs recorded their inputs are never reported as stale.
    expect(state({ node_1: { latestTaskId: 'task_1', status: 'succeeded' } })).toBe('succeeded')
    expect(state({ node_1: { latestTaskId: 'task_2', status: 'running', inputDigests: { task_2: 'earlier-inputs' } } })).toBe('running')
  })

  test('joins document rows to canvas nodes by stable id', () => {
    const result = join({
      documentId: 'doc_1',
      nodes: [videoNode('node_1', 'sh_a1b2'), groupNode('group_1', 'sh_a1b2')],
      runtimeByNodeId: { node_1: { latestTaskId: 'task_1', status: 'succeeded' } },
      storyboardText: storyboard,
    })
    expect(result.rows).toHaveLength(2)
    expect(result.rows[0]).toEqual({
      body: 'Cliff edge. @char_hero looks down.',
      boundGroupId: 'group_1',
      boundNodeId: 'node_1',
      durationSeconds: 12,
      index: 1,
      latestTaskId: 'task_1',
      shotId: 'sh_a1b2',
      state: 'succeeded',
      summary: 'Cliff edge. @char_hero looks down.',
    })
    // Shot two exists in the document but has no node yet: it is not waiting to
    // be run, it is waiting to be compiled, and the row says which.
    expect(result.rows[1]?.index).toBe(2)
    expect(result.rows[1]?.state).toBe('unplanned')
  })

  test('running and failed node states surface on the row', () => {
    const result = join({
      documentId: 'doc_1',
      nodes: [videoNode('node_1', 'sh_a1b2'), videoNode('node_2', 'sh_c3d4')],
      runtimeByNodeId: {
        node_1: { status: 'running' },
        node_2: { status: 'failed' },
      },
      storyboardText: storyboard,
    })
    expect(result.rows.map((row) => row.state)).toEqual(['running', 'failed'])
  })

  test('a hand-edited row without an id stays visible as unbound', () => {
    const result = join({
      documentId: 'doc_1',
      nodes: [],
      runtimeByNodeId: {},
      storyboardText: '#shot 1\nduration: 3s\n---\nNo id here.',
    })
    expect(result.rows[0]?.index).toBe(1)
    expect(result.rows[0]?.state).toBe('unbound')
    expect(result.rows[0]?.shotId).toBeUndefined()
  })

  test('re-editing the document leaves removed shots as orphan nodes, not lost rows', () => {
    const result = join({
      documentId: 'doc_1',
      nodes: [videoNode('node_1', 'sh_a1b2'), videoNode('node_gone', 'sh_zzzz')],
      runtimeByNodeId: {},
      storyboardText: storyboard,
    })
    expect(result.orphanNodeIds).toEqual(['node_gone'])
    expect(result.rows).toHaveLength(2)
  })

  test('a second node created for a bound shot is a candidate, never a second binding', () => {
    const nodes = [videoNode('node_old', 'sh_a1b2'), videoNode('node_new', 'sh_a1b2')]
    const result = join({ documentId: 'doc_1', nodes, runtimeByNodeId: {}, storyboardText: storyboard })
    expect(result.rows[0]?.boundNodeId).toBe('node_old')
    expect(result.rows[0]?.candidateNodeIds).toEqual(['node_new'])
    expect(result.rows[0]?.state).toBe('not_generated')
    expect(unplannedShotIds(result.rows)).not.toContain('sh_a1b2')
    // Rebinding moves the row to the other node; the previous one becomes the candidate.
    const rebound = join({ documentId: 'doc_1', nodes, runtimeByNodeId: {}, storyboardText: storyboard,
      shotBindings: bindShot({}, { documentId: 'doc_1', shotId: 'sh_a1b2' }, { video: 'node_new' }) })
    expect(rebound.rows[0]?.boundNodeId).toBe('node_new')
    expect(rebound.rows[0]?.candidateNodeIds).toEqual(['node_old'])
  })

  test('a binding to a deleted node reads as no node yet', () => {
    const result = join({ documentId: 'doc_1', nodes: [], runtimeByNodeId: {}, storyboardText: storyboard,
      shotBindings: bindShot({}, { documentId: 'doc_1', shotId: 'sh_a1b2' }, { video: 'node_deleted' }) })
    expect(result.rows[0]?.boundNodeId).toBeUndefined()
    expect(result.rows[0]?.state).toBe('unplanned')
  })

  test('ignores the same shot id when it belongs to another document', () => {
    const foreign = videoNode('node_foreign', 'sh_a1b2')
    if (foreign.data.nodeType === 'video_generation') {
      foreign.data.config.origin = { kind: 'shot', documentId: 'doc_2', shotId: 'sh_a1b2' }
    }
    const result = join({
      documentId: 'doc_1',
      nodes: [foreign],
      runtimeByNodeId: { node_foreign: { status: 'succeeded' } },
      storyboardText: storyboard,
    })
    expect(result.rows[0]?.boundNodeId).toBeUndefined()
    expect(result.rows[0]?.state).toBe('unplanned')
  })

  test('keeps the readable shots when one block is malformed', () => {
    const result = join({
      documentId: 'doc_1',
      nodes: [],
      runtimeByNodeId: {},
      storyboardText: [
        '#shot 1 [sh_a1b2]',
        'duration: a while',
        '---',
        'A.',
        '',
        '#shot 2 [sh_c3d4]',
        'duration: 8s',
        '---',
        'B.',
      ].join('\n'),
    })

    expect(result.rows.map((row) => row.shotId)).toEqual(['sh_a1b2', 'sh_c3d4'])
    // An unreadable duration falls back to the default; it no longer blocks the storyboard.
    expect(result.parseErrors).toEqual([])
  })

  test('reports parse errors without dropping the rows it could read', () => {
    const result = join({
      documentId: 'doc_1',
      nodes: [],
      runtimeByNodeId: {},
      storyboardText: 'not a storyboard at all',
    })
    expect(result.parseErrors.length).toBeGreaterThan(0)
    expect(result.rows).toHaveLength(0)
  })

  test('does not offer bound nodes for cleanup when their headers are unreadable', () => {
    const result = join({
      documentId: 'doc_1',
      nodes: [videoNode('node_1', 'sh_a1b2'), videoNode('node_2', 'sh_c3d4')],
      runtimeByNodeId: {},
      storyboardText: storyboard.replace('#shot 1', '#shot one'),
    })
    expect(result.parseErrors.length).toBeGreaterThan(0)
    expect(result.orphanNodeIds).toEqual([])
  })
  test('deleting a header or identity alone never offers its bound video for cleanup', () => {
    for (const text of [storyboard.replace('#shot 1', ''), storyboard.replace('#shot 2 [sh_c3d4]', ''), storyboard.replace('[sh_c3d4]', '')]) {
      expect(join({ documentId: 'doc_1', nodes: [videoNode('node_1', 'sh_a1b2'), videoNode('node_2', 'sh_c3d4')], runtimeByNodeId: {}, storyboardText: text }).orphanNodeIds).toEqual([])
    }
  })
})

describe('unplannedShotIds', () => {
  test('covers only shots with no video node, failures included as planned', () => {
    const result = join({
      documentId: 'doc_1',
      nodes: [videoNode('node_1', 'sh_a1b2')],
      runtimeByNodeId: { node_1: { status: 'failed' } },
      storyboardText: storyboard,
    })
    // A failed shot already has its node: rerunning it belongs to the
    // shot-video stage, not to planning the storyboard again.
    expect(unplannedShotIds(result.rows)).toEqual(['sh_c3d4'])
  })
})

describe('storyboardExportItems', () => {
  test('preserves Seedance MOV output filenames after media URLs are replaced during storage', () => {
    expect(storyboardExportItems([{ body: 'Shot', index: 1, state: 'succeeded', summary: 'Shot', latestTaskId: 'task_mov' }], {
      task_mov: { resources: [{ id: 'video_mov', index: 0, kind: 'video', role: 'generated_video', mediaObjectId: 'media_mov', url: 'mina://media/media_mov', metadata: { outputFormat: 'mov' } }], variables: {} },
    })).toEqual([{ filename: '01_shot-1.mov', mediaObjectId: 'media_mov' }])
  })

  test('keeps storyboard order and skips shots without a generated video', () => {
    const result = join({
      documentId: 'doc_1',
      nodes: [videoNode('node_1', 'sh_a1b2'), videoNode('node_2', 'sh_c3d4')],
      runtimeByNodeId: {
        node_1: { latestTaskId: 'task_1', status: 'succeeded' },
        node_2: { status: 'running' },
      },
      storyboardText: storyboard,
    })
    expect(storyboardExportItems(result.rows, {
      task_1: {
        resources: [{
          id: 'resource_1',
          index: 0,
          kind: 'video',
          mediaObjectId: 'media_1',
          role: 'generated_video',
          url: 'https://example.test/video.mp4',
        }],
        variables: {},
      },
    })).toEqual([{ filename: '01_shot-1.mp4', mediaObjectId: 'media_1' }])
  })
})

describe('a continuation against the continued shot’s version on show (design 37 §7)', () => {
  const row = (shotId: string, extra: Partial<ShotRow> = {}): ShotRow => ({ body: '', index: Number(shotId.slice(-1)), shotId, state: 'succeeded', summary: '', boundNodeId: `node_${shotId}`, ...extra })
  const rows = [row('sh_1'), row('sh_2', { continues: { shotId: 'sh_1' }, latestTaskId: 'task_next' })]
  const read = (taskId: string) => ({ config: { media: { referenceImages: [{ source: { type: 'workflow_current_media', nodeId: 'node_sh_1', taskId } }] } } })

  test('reading the version shown now is current', () => {
    const marked = markContinuedFromEarlierVersion(rows, { nodes: [], outputTaskOf: () => 'task_prev_2', taskById: () => read('task_prev_2') })
    expect(marked[1]?.continuedFromEarlierVersion).toBeUndefined()
  })

  test('reading another version is marked', () => {
    const marked = markContinuedFromEarlierVersion(rows, { nodes: [], outputTaskOf: () => 'task_prev_2', taskById: () => read('task_prev_1') })
    expect(marked[1]?.continuedFromEarlierVersion).toBe(true)
  })
  test('a video made before it continued the shot is marked (design 38)', () => {
    const marked = markContinuedFromEarlierVersion(rows, { nodes: [], outputTaskOf: () => 'task_prev_2', taskById: () => ({ config: { media: { referenceImages: [] } } }) })
    expect(marked[1]?.renderedWithoutContinuation).toBe(true)
    expect(markContinuedFromEarlierVersion(rows, { nodes: [], outputTaskOf: () => 'task_prev_2', taskById: () => undefined })[1]?.renderedWithoutContinuation).toBeUndefined()
  })

  test('a continuation a run holds while the shot it continues renders is waiting (design 38)', () => {
    const waiting = markWaitingContinuations(rows, { pendingInRun: nodeId => nodeId === 'node_sh_2', rendering: nodeId => nodeId === 'node_sh_1' })
    expect(waiting[1]?.waitingForContinued).toBe(true)
    expect(markWaitingContinuations(rows, { pendingInRun: nodeId => nodeId === 'node_sh_2', rendering: () => false })[1]?.waitingForContinued).toBeUndefined()
  })
})
