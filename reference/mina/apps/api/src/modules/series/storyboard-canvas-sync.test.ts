import { expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { StoryDocument } from '@mina/contracts/modules/series/story-document'
import { storyboardInputBindings, storyboardNodeFingerprint, type StoryboardVideoSync } from '@mina/contracts/modules/series/storyboard-video-sync'
import { bindShot, readsLastFrameOf, shotRefOfNode, type ShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import { synchronizeStoryboardSnapshot, type StoryboardCanvasSnapshot } from './storyboard-canvas-sync'
import type { StoryboardPromptRevision } from '@mina/contracts/modules/canvas/node-form-revise'
import { promptDigest, shotPromptEdited } from '@mina/contracts/modules/series/shot-compile-inputs'

const content = '#shot 1 [sh_0001]\nduration: 5s\n---\nFirst.\n\n#shot 2 [sh_0002]\nduration: 5s\n---\nSecond.'
const document: StoryDocument = { id: 'doc', accountId: 'account', scope: { type: 'workflow', id: 'workflow' }, docType: 'storyboard', format: 'storyboard', content, version: 1, title: 'Storyboard', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
const video = (shotId = 'sh_0001'): WorkflowCanvasNode => ({ id: `video_${shotId}`, type: 'video_generation', position: { x: 10, y: 20 },
  data: { nodeType: 'video_generation', title: 'Shot', config: { origin: { kind: 'shot', documentId: 'doc', shotId }, task: { kind: 'video_generation', provider: 'dev', model: 'dev-video', prompt: 'Hand-edited prompt', params: { durationSeconds: 5 } } }, mediaView: { taskId: 'finished', outputResourceId: 'video-output' } } })
/** Binds each fixture video to its origin shot (first one wins) and its flow-group parent. */
const canvas = (nodes: WorkflowCanvasNode[], edges: StoryboardCanvasSnapshot['edges'] = [], bindings?: ShotBindings): StoryboardCanvasSnapshot => {
  let shotBindings: ShotBindings = {}
  for (const node of nodes) {
    if (node.data.nodeType !== 'video_generation' || !node.data.config.origin) continue
    const ref = { documentId: node.data.config.origin.documentId, shotId: node.data.config.origin.shotId }
    if (shotBindings[`${ref.documentId}:${ref.shotId}`]) continue
    const parent = nodes.find(entry => entry.id === node.parentId && entry.data.nodeType === 'flow_group')
    shotBindings = bindShot(shotBindings, ref, { video: node.id, ...(parent ? { group: parent.id } : {}) })
  }
  return { nodes, edges, shotBindings: bindings ?? shotBindings }
}
const revision = (node: WorkflowCanvasNode): StoryboardVideoSync => ({ documentId: 'doc', workflowId: 'workflow', baseVersion: 1, planId: 'plan',
  expectedBindings: [{ shotId: 'sh_0001', nodeId: node.id, fingerprint: storyboardNodeFingerprint(node) }],
  items: [{ key: 'shot-1', identity: { kind: 'shot', documentId: 'doc', shotId: 'sh_0001' }, title: 'Shot 1', status: 'planned', edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
    nodes: [{ key: 'video', nodeType: 'video_generation', title: 'Shot 1', prompt: 'Revised prompt', promptMentions: [], mediaSlots: [], taskDraft: { kind: 'video_generation', provider: 'dev', model: 'dev-video', params: { durationSeconds: 5 }, prompt: 'Revised prompt' } }] }] })

test('node form revision preserves node inputs, connections and neighboring shots', () => {
  const node = video()
  if (node.data.nodeType !== 'video_generation') throw new Error('fixture')
  node.data.mediaSlots = { referenceImages: [{ id: 'reference', slot: 'referenceImages', order: 0, required: true,
    source: { type: 'node_output', nodeId: 'upstream', resolve: 'current_media' } }] }
  const other = video('sh_0002')
  const edges = [{ id: 'edge', source: 'upstream', target: node.id, type: 'media' as const, data: {} }]
  const form: StoryboardPromptRevision = { documentId: 'doc', workflowId: 'workflow', baseVersion: 1, nodeId: node.id,
    shotId: 'sh_0001', fingerprint: storyboardNodeFingerprint(node), beforeBody: 'First.', body: 'Revised.', prompt: 'Cinematic revised prompt.' }
  const next = synchronizeStoryboardSnapshot(canvas([node, other], edges), document,
    { ...document, content: content.replace('First.', 'Revised.'), version: 2 }, undefined, form)
  expect(next.nodes[0]?.data).toMatchObject({ mediaSlots: node.data.mediaSlots, mediaView: node.data.mediaView,
    config: { task: { ...node.data.config.task!, prompt: form.prompt } } })
  expect(next.nodes[1]?.data.config).toEqual(other.data.config)
  expect(next.edges).toEqual(edges)
  const upstream: WorkflowCanvasNode = { id: 'upstream', type: 'image_generation', position: { x: 0, y: 0 },
    data: { nodeType: 'image_generation', title: 'Reference', config: { task: { kind: 'image_generation', provider: 'dev', model: 'dev-image', params: {}, prompt: 'Original reference' } } } }
  const guarded = { ...form, expectedAuxiliaryBindings: storyboardInputBindings([node, upstream], node) }
  expect(guarded.expectedAuxiliaryBindings).toHaveLength(1)
  expect(() => synchronizeStoryboardSnapshot(canvas([node], edges), document,
    { ...document, content: content.replace('First.', 'Revised.') }, undefined, guarded)).toThrow('dependency changed')
  if (upstream.data.nodeType === 'image_generation') upstream.data.config.task!.prompt = 'Edited reference'
  expect(() => synchronizeStoryboardSnapshot(canvas([node, upstream], edges), document,
    { ...document, content: content.replace('First.', 'Revised.') }, undefined, guarded)).toThrow('dependency changed')
  // Deleted, replaced, or rebound to another node: the revision targets a node that is no longer the shot's video.
  const replacement = { ...node, id: 'replacement' }
  for (const snapshot of [canvas([]), canvas([replacement]),
    canvas([node, replacement], edges, bindShot({}, { documentId: 'doc', shotId: 'sh_0001' }, { video: 'replacement' }))]) {
    expect(() => synchronizeStoryboardSnapshot(snapshot, document, { ...document, content: content.replace('First.', 'Revised.') }, undefined, form)).toThrow()
  }
  // A candidate created for the same shot does not block revising the bound video.
  expect(() => synchronizeStoryboardSnapshot(canvas([node, { ...node, id: 'candidate' }], edges), document,
    { ...document, content: content.replace('First.', 'Revised.'), version: 2 }, undefined, form)).not.toThrow()
  const changed = structuredClone(node)
  if (changed.data.nodeType !== 'video_generation') throw new Error('fixture')
  changed.data.mediaSlots!.referenceImages![0]!.source = { type: 'media_object', mediaObjectId: 'new-input' }
  expect(() => synchronizeStoryboardSnapshot(canvas([changed], edges), document, { ...document, content: content.replace('First.', 'Revised.') }, undefined, form)).toThrow()
})

test('table-only edits do not create canvas content; planned insertions create exactly one bound draft', () => {
  const after = { ...document, content: `${content}\n\n#shot 3 [sh_0003]\nduration: 5s\n---\nThird.`, version: 2 }
  expect(synchronizeStoryboardSnapshot(canvas([]), document, after).nodes).toEqual([])
  const next = synchronizeStoryboardSnapshot(canvas([video()]), document, after)
  expect(next.nodes.filter(node => node.data.nodeType === 'video_generation')).toHaveLength(2)
  const created = next.nodes.at(-1)!
  expect(created.data.config).toMatchObject({ origin: { kind: 'shot', shotId: 'sh_0003' }, task: { prompt: 'Third.' } })
  expect(shotRefOfNode(next.shotBindings, created.id)).toMatchObject({ shotId: 'sh_0003', role: 'video' })
  expect(synchronizeStoryboardSnapshot(next, after, after).nodes).toHaveLength(2)
})

test('explicit AI revision updates the existing hand-edited node and retains video and position', () => {
  const node = video()
  const other = video('sh_0002')
  const next = synchronizeStoryboardSnapshot(canvas([node, other]), document, { ...document, content: content.replace('First.', 'Revised.'), version: 2 }, revision(node))
  expect(next.nodes).toHaveLength(2)
  const revised = next.nodes.find(entry => entry.id === node.id)!
  expect(revised.position).toEqual(node.position)
  expect(revised.data).toMatchObject({ mediaView: node.data.nodeType === 'video_generation' ? node.data.mediaView : undefined,
    config: { task: { prompt: 'Revised prompt' }, origin: { kind: 'shot', documentId: 'doc', shotId: 'sh_0001' } } })
  expect(next.shotBindings['doc:sh_0001']).toEqual({ video: node.id })
  expect(next.nodes.find(entry => entry.id === other.id)?.data.config).toEqual(other.data.config)
})

test('concurrent prompt changes, deleted nodes and rebinding reject the entire revision', () => {
  const node = video()
  const sync = revision(node)
  const edited = structuredClone(node)
  if (edited.data.nodeType === 'video_generation') edited.data.config.task!.prompt = 'New human edit'
  const other = { ...node, id: 'other' }
  for (const snapshot of [canvas([edited]), canvas([]),
    canvas([node, other], [], bindShot({}, { documentId: 'doc', shotId: 'sh_0001' }, { video: other.id }))]) {
    expect(() => synchronizeStoryboardSnapshot(snapshot, document, document, sync)).toThrow('while AI was working')
  }
})

test('a node bound while AI was working rejects the sync instead of planting a second video', () => {
  const sync: StoryboardVideoSync = { ...revision(video()), expectedBindings: [{ shotId: 'sh_0001' }] }
  expect(() => synchronizeStoryboardSnapshot(canvas([video()]), document, document, sync)).toThrow('while AI was working')
  const next = synchronizeStoryboardSnapshot(canvas([]), document, document, sync)
  const videos = next.nodes.filter(node => node.data.nodeType === 'video_generation')
  expect(videos).toHaveLength(1)
  expect(next.shotBindings['doc:sh_0001']?.video).toBe(videos[0]!.id)
  expect(videos[0]!.data.config).toMatchObject({ origin: { kind: 'shot', shotId: 'sh_0001' }, planItemRef: { planId: 'plan' } })
})

test('a candidate for the same shot never blocks editing the shot, and only the bound video follows the text', () => {
  const node = video()
  const candidate = { ...video(), id: 'candidate' }
  const next = synchronizeStoryboardSnapshot(canvas([node, candidate]), document, { ...document, content: content.replace('First.', 'Edited by hand.') })
  const prompt = (id: string) => { const entry = next.nodes.find(item => item.id === id); return entry?.data.nodeType === 'video_generation' ? entry.data.config.task?.prompt : undefined }
  expect(prompt(node.id)).toBe('Edited by hand.')
  expect(prompt(candidate.id)).toBe('Hand-edited prompt')
})

test('bulk sync rejects missing selected shots and colliding plan node keys', () => {
  const first = video()
  const second = video('sh_0002')
  const sync = revision(first)
  sync.expectedBindings.push({ shotId: 'sh_0002', nodeId: second.id, fingerprint: storyboardNodeFingerprint(second) })
  const snapshot = canvas([first, second])
  expect(() => synchronizeStoryboardSnapshot(snapshot, document, document, sync)).toThrow('every selected shot exactly once')
  sync.items.push({ ...structuredClone(sync.items[0]!), key: 'shot-2', identity: { kind: 'shot', documentId: 'doc', shotId: 'sh_0002' } })
  expect(() => synchronizeStoryboardSnapshot(snapshot, document, document, sync)).toThrow('duplicate node keys')
  expect(snapshot.nodes.map(node => node.data.nodeType === 'video_generation' ? node.data.config.task?.prompt : undefined)).toEqual(['Hand-edited prompt', 'Hand-edited prompt'])
})

test('deletion removes owned nodes and dangling dependencies but does not modify surviving videos', () => {
  const node = video()
  node.parentId = 'group'; node.extent = 'parent'
  const group: WorkflowCanvasNode = { id: 'group', type: 'flow_group', position: { x: 0, y: 0 }, data: { nodeType: 'flow_group', title: 'Shot', config: { origin: { kind: 'shot', documentId: 'doc', shotId: 'sh_0001' } } } }
  const candidate = { ...video(), id: 'candidate' }
  const other = video('sh_0002')
  const next = synchronizeStoryboardSnapshot(canvas([group, node, candidate, other], [{ id: 'edge', type: 'media', source: node.id, target: other.id, data: {} }]), document,
    { ...document, content: '#shot 1 [sh_0002]\nduration: 5s\n---\nSecond.', version: 2 })
  expect(next.nodes.map(entry => entry.id)).toEqual([other.id])
  expect(next.edges).toEqual([])
  expect(next.nodes[0]?.data.config).toEqual(other.data.config)
  expect(next.shotBindings).toEqual({ 'doc:sh_0002': { video: other.id } })
})

test('an incomplete draft cannot delete bound nodes; deleting the last valid block can', () => {
  const snapshot = canvas([video()])
  expect(synchronizeStoryboardSnapshot(snapshot, document, { ...document, content: 'Malformed draft' })).toBe(snapshot)
  expect(synchronizeStoryboardSnapshot(snapshot, document, { ...document, content: '' }).nodes).toEqual([])
})

test('manual edits synchronize the prompt and keep the retained media', () => {
  const node = video()
  const next = synchronizeStoryboardSnapshot(canvas([node]), document, { ...document, content: content.replace('First.', 'Edited by hand.') })
  expect(next.nodes[0]?.data).toMatchObject({ config: { task: { prompt: 'Edited by hand.' } }, mediaView: { taskId: 'finished', outputResourceId: 'video-output' } })
})

test('a compiled video keeps its compiled prompt when the storyboard text changes', () => {
  const node = video()
  if (node.data.nodeType !== 'video_generation') throw new Error('fixture')
  node.data.config = { ...node.data.config, task: { ...node.data.config.task!, prompt: 'Compiled prompt' },
    planItemRef: { identityKey: 'shot:doc:sh_0001', planId: 'plan', documentVersion: 1,
      compileInputs: { shot: 'digest', refs: [], prompt: promptDigest('Compiled prompt') } as never } }
  const next = synchronizeStoryboardSnapshot(canvas([node]), document, { ...document, content: content.replace('First.', 'Edited text.'), version: 2 })
  const kept = next.nodes[0]!
  expect(kept.data.nodeType === 'video_generation' && kept.data.config.task?.prompt).toBe('Compiled prompt')
  expect(kept.data.nodeType === 'video_generation' && shotPromptEdited(kept.data.config.planItemRef?.compileInputs, kept.data.config.task?.prompt)).toBe(false)
})

test('AI revisions reject changed auxiliary inputs and remove only obsolete owned dependencies', () => {
  const node = video()
  const aux: WorkflowCanvasNode = { id: 'old-image', type: 'image_generation', position: { x: 0, y: 0 }, data: {
    nodeType: 'image_generation', title: 'Reference', config: { planItemRef: { identityKey: 'shot:doc:sh_0001', planId: 'old' },
      task: { kind: 'image_generation', provider: 'dev', model: 'image', prompt: 'Reference', params: {} } },
  } }
  const sync = { ...revision(node), expectedAuxiliaryBindings: [{ nodeId: aux.id, fingerprint: storyboardNodeFingerprint(aux) }] }
  const next = synchronizeStoryboardSnapshot(canvas([node, aux]), document, document, sync)
  expect(next.nodes.some(entry => entry.id === aux.id)).toBe(false)
  const edited = structuredClone(aux)
  if (edited.data.nodeType === 'image_generation') edited.data.config.task!.prompt = 'Edited reference'
  expect(() => synchronizeStoryboardSnapshot(canvas([node, edited]), document, document, sync)).toThrow('dependency changed')
})

test('a per-shot plan leaves out the shot edited meanwhile and lands the rest; with nothing left it rejects', () => {
  const first = video()
  const second = video('sh_0002')
  const sync: StoryboardVideoSync = { ...revision(first), perShot: true }
  sync.expectedBindings.push({ shotId: 'sh_0002', nodeId: second.id, fingerprint: storyboardNodeFingerprint(second) })
  const secondItem = structuredClone(sync.items[0]!)
  sync.items.push({ ...secondItem, key: 'shot-2', identity: { kind: 'shot', documentId: 'doc', shotId: 'sh_0002' }, nodes: [{ ...secondItem.nodes[0]!, key: 'video-2' }] })
  // The person rewrote shot two's prompt on the canvas while the AI was working.
  const edited = structuredClone(second)
  if (edited.data.nodeType === 'video_generation') edited.data.config.task!.prompt = 'Edited meanwhile'
  const promptOf = (nodes: WorkflowCanvasNode[], id: string) => {
    const node = nodes.find(entry => entry.id === id)
    return node?.data.nodeType === 'video_generation' ? node.data.config.task?.prompt : undefined
  }

  const landed = synchronizeStoryboardSnapshot(canvas([first, edited]), document, document, sync)
  expect(landed.skippedShotIds).toEqual(['sh_0002'])
  expect(promptOf(landed.nodes, first.id)).toBe('Revised prompt')
  expect(promptOf(landed.nodes, second.id)).toBe('Edited meanwhile')

  // The same plan without the flag is one unit: the edit rejects all of it.
  expect(() => synchronizeStoryboardSnapshot(canvas([first, edited]), document, document, { ...sync, perShot: false })).toThrow('while AI was working')
  const bothEdited = structuredClone(first)
  if (bothEdited.data.nodeType === 'video_generation') bothEdited.data.config.task!.prompt = 'Also edited'
  expect(() => synchronizeStoryboardSnapshot(canvas([bothEdited, edited]), document, document, sync)).toThrow('Every selected video node')
})

test('a continuation lands as the previous shot video\'s last frame, wired as image 1 with a media edge (design 36)', () => {
  const continued = '#shot 1 [sh_0001]\nduration: 5s\n---\nFirst.\n\n#shot 2 [sh_0002]\nduration: 5s\ncontinues: sh_0001 | same take\n---\nSecond.'
  const after = { ...document, content: continued, version: 2 }
  const item = (shotId: string, index: number, mediaSlots: StoryboardVideoSync['items'][number]['nodes'][number]['mediaSlots']): StoryboardVideoSync['items'][number] => ({
    key: `shot-${index}`, identity: { kind: 'shot', documentId: 'doc', shotId }, title: `Shot ${index}`, status: 'planned', edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
    nodes: [{ key: `video-${index}`, nodeType: 'video_generation', title: `Shot ${index}`, prompt: `Prompt ${index}`, promptMentions: [], mediaSlots,
      taskDraft: { kind: 'video_generation', provider: 'dev', model: 'dev-video', params: { durationSeconds: 5 }, prompt: `Prompt ${index}` } }] })
  const sync: StoryboardVideoSync = { documentId: 'doc', workflowId: 'workflow', baseVersion: 1, planId: 'plan', expectedBindings: [{ shotId: 'sh_0001' }, { shotId: 'sh_0002' }], items: [
    item('sh_0001', 1, []),
    item('sh_0002', 2, [{ key: 'prev', slot: 'referenceImages', order: 0, required: true, source: { type: 'shot_output', shotId: 'sh_0001', role: 'last_frame' } }]),
  ] }
  const next = synchronizeStoryboardSnapshot(canvas([]), document, after, sync)
  const videoOf = (shotId: string) => next.nodes.find(node => node.data.nodeType === 'video_generation' && node.data.config.origin?.shotId === shotId)!
  const first = videoOf('sh_0001'), second = videoOf('sh_0002')
  if (second.data.nodeType !== 'video_generation') throw new Error('fixture')
  expect(second.data.mediaSlots?.referenceImages?.[0]?.source).toEqual({ type: 'node_output', nodeId: first.id, resolve: 'current_media',
    selector: { resourceKind: 'image', role: 'last_frame', index: 0 } })
  expect(next.edges).toContainEqual(expect.objectContaining({ source: first.id, target: second.id, type: 'media' }))
})

test('a continuation compiled before the shot it continues has a video is linked once that shot has one, and only once (design 39)', () => {
  const continued = '#shot 1 [sh_0001]\nduration: 5s\n---\nFirst.\n\n#shot 2 [sh_0002]\nduration: 5s\ncontinues: sh_0001 | same take\n---\nSecond.'
  const after = { ...document, content: continued, version: 2 }
  const item = (shotId: string, index: number, mediaSlots: StoryboardVideoSync['items'][number]['nodes'][number]['mediaSlots']): StoryboardVideoSync['items'][number] => ({
    key: `shot-${index}`, identity: { kind: 'shot', documentId: 'doc', shotId }, title: `Shot ${index}`, status: 'planned', edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
    compileInputs: { shot: `digest-${index}`, refs: [], ...(index === 2 ? { continues: 'sh_0001' } : {}) },
    nodes: [{ key: `video-${index}`, nodeType: 'video_generation', title: `Shot ${index}`, prompt: `Prompt ${index}`, promptMentions: [], mediaSlots,
      taskDraft: { kind: 'video_generation', provider: 'dev', model: 'dev-video', params: { durationSeconds: 5 }, prompt: `Prompt ${index}` } }] })
  const secondItem = item('sh_0002', 2, [
    { key: 'prev', slot: 'referenceImages', order: 0, required: true, source: { type: 'shot_output', shotId: 'sh_0001', role: 'last_frame' } },
    { key: 'ref', slot: 'referenceImages', order: 1, required: true, source: { type: 'media_object', mediaObjectId: 'media_char' } },
  ])
  // Shot 2 alone first (shot 1 failed to compile, or was left out): it has nothing to read yet.
  const alone = synchronizeStoryboardSnapshot(canvas([]), { ...after, version: 1 }, after,
    { documentId: 'doc', workflowId: 'workflow', baseVersion: 1, planId: 'plan', expectedBindings: [{ shotId: 'sh_0002' }], items: [secondItem] })
  const videoOf = (nodes: WorkflowCanvasNode[], shotId: string) => nodes.find(node => node.data.nodeType === 'video_generation' && node.data.config.origin?.shotId === shotId)
  const lone = videoOf(alone.nodes, 'sh_0002')!
  if (lone.data.nodeType !== 'video_generation') throw new Error('fixture')
  expect(lone.data.mediaSlots?.referenceImages?.map(entry => entry.order)).toEqual([1])
  expect(lone.data.config.planItemRef?.pendingContinuation).toEqual({ shotId: 'sh_0001', slot: 'referenceImages', order: 0, required: true })
  expect(readsLastFrameOf(lone, 'video_sh_0001')).toBe(false)

  // Compiling shot 1 later links shot 2, which was not part of that compile.
  const later = synchronizeStoryboardSnapshot(alone, after, { ...after, version: 3 },
    { documentId: 'doc', workflowId: 'workflow', baseVersion: 2, planId: 'plan-2', expectedBindings: [{ shotId: 'sh_0001' }], items: [item('sh_0001', 1, [])] })
  const first = videoOf(later.nodes, 'sh_0001')!, second = videoOf(later.nodes, 'sh_0002')!
  if (second.data.nodeType !== 'video_generation') throw new Error('fixture')
  expect(second.data.mediaSlots?.referenceImages?.map(entry => entry.order)).toEqual([0, 1])
  expect(readsLastFrameOf(second, first.id)).toBe(true)
  expect(second.data.config.planItemRef?.pendingContinuation).toBeUndefined()
  expect(later.edges).toContainEqual(expect.objectContaining({ source: first.id, target: second.id, type: 'media' }))

  // A link the person removes afterwards stays removed.
  const unlinked = structuredClone(later)
  const node = unlinked.nodes.find(entry => entry.id === second.id)!
  if (node.data.nodeType !== 'video_generation') throw new Error('fixture')
  node.data.mediaSlots = { referenceImages: node.data.mediaSlots!.referenceImages!.filter(entry => entry.order !== 0) }
  unlinked.edges = unlinked.edges.filter(edge => edge.target !== second.id || edge.source !== first.id)
  const saved = synchronizeStoryboardSnapshot(unlinked, { ...after, version: 3 }, { ...after, version: 4 })
  expect(readsLastFrameOf(saved.nodes.find(entry => entry.id === second.id), first.id)).toBe(false)
})
