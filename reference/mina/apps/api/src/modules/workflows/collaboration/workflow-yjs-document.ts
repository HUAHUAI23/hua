import type { PlanItemRef, ShotOrigin, WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { diffShotBindings, resolveShotBindings, type ShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import type { NodeMediaSlots, VideoInput } from '@mina/contracts/modules/media'
import type { StoryAssetBinding } from '@mina/contracts/modules/story-assets'
import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'
import * as Y from 'yjs'

export interface WorkflowYDocHandles {
  edgeOrder: Y.Array<string>
  edges: Y.Map<unknown>
  meta: Y.Map<unknown>
  nodeFrames: Y.Map<unknown>
  nodeOrder: Y.Array<string>
  nodes: Y.Map<unknown>
  /** Shot → node bindings; deliberately outside every undo scope. */
  shotBindings: Y.Map<unknown>
  ydoc: Y.Doc
}

export interface WorkflowYjsExportSnapshot {
  edges: WorkflowCanvasEdge[]
  nodes: WorkflowCanvasNode[]
  shotBindings: ShotBindings
}

export const createWorkflowYDoc = (): WorkflowYDocHandles => {
  const ydoc = new Y.Doc()
  return {
    edgeOrder: ydoc.getArray<string>('edgeOrder'),
    edges: ydoc.getMap<unknown>('edges'),
    meta: ydoc.getMap<unknown>('meta'),
    nodeFrames: ydoc.getMap<unknown>('nodeFrames'),
    nodeOrder: ydoc.getArray<string>('nodeOrder'),
    nodes: ydoc.getMap<unknown>('nodes'),
    shotBindings: ydoc.getMap<unknown>('shotBindings'),
    ydoc,
  }
}

/** Writes only the keys whose value changes, so unchanged bindings never produce an update. */
export const writeShotBindings = (y: WorkflowYDocHandles, current: ShotBindings, next: ShotBindings): boolean => {
  const changes = diffShotBindings(current, next)
  for (const change of changes) {
    if (change.binding) y.shotBindings.set(change.key, cloneJson(change.binding))
    else y.shotBindings.delete(change.key)
  }
  return changes.length > 0
}

const replaceArray = <TValue>(array: Y.Array<TValue>, values: readonly TValue[]): void => {
  if (array.length > 0) {
    array.delete(0, array.length)
  }
  if (values.length > 0) {
    array.insert(0, [...values])
  }
}

const unique = <TValue>(values: readonly TValue[]): TValue[] => Array.from(new Set(values))

type WorkflowYNodeFrame = Pick<WorkflowCanvasNode, 'position'> &
  Partial<Pick<WorkflowCanvasNode, 'extent' | 'height' | 'parentId' | 'width'>>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !(value instanceof Y.Map) && !(value instanceof Y.Array) && !(value instanceof Y.Text)

const cloneJson = <TValue>(value: TValue): TValue => structuredClone(value)

const ensureYMap = (map: Y.Map<unknown>, key: string): { created: boolean; yMap: Y.Map<unknown> } => {
  const current = map.get(key)
  if (current instanceof Y.Map) {
    return { created: false, yMap: current }
  }
  const next = new Y.Map<unknown>()
  map.set(key, next)
  return { created: true, yMap: next }
}

const replaceYText = (text: Y.Text, value: string): void => {
  if (text.toString() === value) {
    return
  }
  if (text.length > 0) {
    text.delete(0, text.length)
  }
  if (value.length > 0) {
    text.insert(0, value)
  }
}

const setYText = (map: Y.Map<unknown>, key: string, value: string): void => {
  const current = map.get(key)
  if (current instanceof Y.Text) {
    replaceYText(current, value)
    return
  }
  const text = new Y.Text()
  map.set(key, text)
  if (value.length > 0) {
    text.insert(0, value)
  }
}

const yTextValue = (value: unknown): string | undefined => {
  if (value instanceof Y.Text) {
    return value.toString()
  }
  return typeof value === 'string' ? value : undefined
}

const nodeFrameFromNode = (node: WorkflowCanvasNode): WorkflowYNodeFrame => ({
  position: node.position,
  ...(node.parentId ? { parentId: node.parentId } : {}),
  ...(node.parentId ? { extent: 'parent' as const } : {}),
  ...(node.width !== undefined ? { width: node.width } : {}),
  ...(node.height !== undefined ? { height: node.height } : {}),
})

const applyNodeFrame = (node: WorkflowCanvasNode, frame: unknown): WorkflowCanvasNode => {
  if (!frame || typeof frame !== 'object' || !('position' in frame)) {
    return node
  }
  const typedFrame = frame as WorkflowYNodeFrame
  const { extent: _extent, parentId: _parentId, ...nodeWithoutParentFrame } = node
  return {
    ...nodeWithoutParentFrame,
    position: typedFrame.position,
    ...(typedFrame.parentId ? { parentId: typedFrame.parentId } : {}),
    ...(typedFrame.parentId ? { extent: 'parent' as const } : {}),
    ...(typedFrame.width !== undefined ? { width: typedFrame.width } : {}),
    ...(typedFrame.height !== undefined ? { height: typedFrame.height } : {}),
  }
}

const writeNodeFrameToYMap = (map: Y.Map<unknown>, node: WorkflowCanvasNode): void => {
  const frame = nodeFrameFromNode(node)
  map.set('position', cloneJson(frame.position))
  if (frame.parentId) {
    map.set('parentId', frame.parentId)
  } else {
    map.delete('parentId')
  }
  if (frame.extent) {
    map.set('extent', frame.extent)
  } else {
    map.delete('extent')
  }
  if (frame.width !== undefined) {
    map.set('width', frame.width)
  } else {
    map.delete('width')
  }
  if (frame.height !== undefined) {
    map.set('height', frame.height)
  } else {
    map.delete('height')
  }
}

const nodeFrameFromYMap = (map: Y.Map<unknown>): WorkflowYNodeFrame | undefined => {
  const position = map.get('position')
  if (!isRecord(position) || typeof position.x !== 'number' || typeof position.y !== 'number') {
    return undefined
  }
  const parentId = map.get('parentId')
  const extent = map.get('extent')
  const width = map.get('width')
  const height = map.get('height')
  return {
    position: cloneJson(position) as WorkflowYNodeFrame['position'],
    ...(typeof parentId === 'string' ? { parentId } : {}),
    ...(extent === 'parent' ? { extent } : {}),
    ...(typeof width === 'number' ? { width } : {}),
    ...(typeof height === 'number' ? { height } : {}),
  }
}

const writeTaskToYMap = (
  map: Y.Map<unknown>,
  task: TaskDraftConfig | undefined,
): void => {
  if (!task) {
    return
  }
  map.set('kind', task.kind)
  map.set('provider', task.provider)
  map.set('model', task.model)
  setYText(map, 'prompt', task.prompt)
  map.set('params', cloneJson(task.params))
}

const taskFromYValue = (value: unknown): TaskDraftConfig | undefined => {
  if (value instanceof Y.Map) {
    const kind = value.get('kind')
    const provider = value.get('provider')
    const model = value.get('model')
    const prompt = yTextValue(value.get('prompt'))
    const params = value.get('params')
    if (
      (kind === 'image_generation' || kind === 'video_generation') &&
      typeof provider === 'string' &&
      typeof model === 'string' &&
      typeof prompt === 'string'
    ) {
      return {
        kind,
        provider,
        model,
        prompt,
        params: isRecord(params) ? cloneJson(params) : {},
      }
    }
    return undefined
  }
  return isRecord(value) ? cloneJson(value) as TaskDraftConfig : undefined
}

const writeAssetBindingToYMap = (
  map: Y.Map<unknown>,
  binding: StoryAssetBinding | undefined,
): void => {
  if (!binding) {
    map.delete('assetBinding')
    return
  }
  map.set('assetBinding', cloneJson(binding))
}

const assetBindingFromYValue = (value: unknown): StoryAssetBinding | undefined =>
  isRecord(value) ? cloneJson(value) as StoryAssetBinding : undefined

const writeConfigToYMap = (
  map: Y.Map<unknown>,
  data: WorkflowCanvasNode['data'],
): void => {
  const origin = data.nodeType === 'video_generation' || data.nodeType === 'flow_group' ? data.config.origin : undefined
  if (data.nodeType === 'flow_group' && data.config.assetIds) map.set('assetIds', cloneJson(data.config.assetIds))
  else map.delete('assetIds')
  // Provenance is written once; a writer without it never erases it.
  if (origin && JSON.stringify(map.get('origin')) !== JSON.stringify(origin)) map.set('origin', cloneJson(origin))
  if (data.nodeType === 'image_generation' || data.nodeType === 'video_generation') {
    if (data.nodeType === 'video_generation' && data.config.videoInput) map.set('videoInput', cloneJson(data.config.videoInput))
    else map.delete('videoInput')
    if (data.config.planItemRef) map.set('planItemRef', cloneJson(data.config.planItemRef))
    else map.delete('planItemRef')
    map.delete('text')
    map.delete('note')
    if (data.config.task) {
      writeTaskToYMap(ensureYMap(map, 'task').yMap, data.config.task)
    } else {
      map.delete('task')
    }
    writeAssetBindingToYMap(
      map,
      data.nodeType === 'image_generation' ? data.config.assetBinding : undefined,
    )
    return
  }
  map.delete('task')
  map.delete('assetBinding')
  map.delete('planItemRef')
  if (data.nodeType === 'local_upload') {
    map.delete('text')
    map.delete('note')
    const next = data.config as Record<string, unknown>
    for (const key of ['mediaObjectId', 'kind', 'mimeType', 'name', 'width', 'height', 'durationSeconds']) {
      if (next[key] !== undefined) {
        map.set(key, next[key])
      } else {
        map.delete(key)
      }
    }
    return
  }
  if (data.nodeType === 'text') {
    map.delete('note')
    setYText(map, 'text', data.config.text)
    return
  }
  if (data.nodeType === 'document_ref') {
    map.delete('text')
    map.delete('note')
    map.set('documentId', data.config.documentId)
    map.set('docType', data.config.docType)
    map.set('version', data.config.version)
    return
  }
  map.delete('text')
  if (data.nodeType === 'node_group') {
    if (data.config.section) {
      map.set('section', cloneJson(data.config.section))
    } else {
      map.delete('section')
    }
  } else {
    map.delete('section')
  }
  if ('note' in data.config && data.config.note !== undefined) {
    map.set('note', data.config.note)
  } else {
    map.delete('note')
  }
}

const configFromYValue = (
  value: unknown,
  nodeType: WorkflowCanvasNode['data']['nodeType'],
): WorkflowCanvasNode['data']['config'] => {
  if (!(value instanceof Y.Map)) {
    if (isRecord(value)) {
      return cloneJson(value) as WorkflowCanvasNode['data']['config']
    }
    return nodeType === 'text' ? { text: '' } : {}
  }
  const rawOrigin = value.get('origin')
  const origin = isRecord(rawOrigin) && rawOrigin.kind === 'shot' && (nodeType === 'video_generation' || nodeType === 'flow_group')
    ? cloneJson(rawOrigin) as ShotOrigin : undefined
  if (nodeType === 'image_generation' || nodeType === 'video_generation') {
    const task = taskFromYValue(value.get('task'))
    const rawPlanRef = value.get('planItemRef')
    const provenance = {
      ...(isRecord(rawPlanRef) ? { planItemRef: cloneJson(rawPlanRef) as PlanItemRef } : {}),
    }
    if (nodeType === 'image_generation') {
      const assetBinding = assetBindingFromYValue(value.get('assetBinding'))
      return {
        ...provenance,
        ...(task ? { task } : {}),
        ...(assetBinding ? { assetBinding } : {}),
      }
    }
    const rawVideoInput = value.get('videoInput')
    return { ...provenance, ...(task ? { task } : {}), ...(origin ? { origin } : {}),
      ...(isRecord(rawVideoInput) ? { videoInput: cloneJson(rawVideoInput) as VideoInput } : {}) }
  }
  if (nodeType === 'text') {
    return { text: yTextValue(value.get('text')) ?? '' }
  }
  if (nodeType === 'local_upload') {
    return cloneJson(value.toJSON()) as WorkflowCanvasNode['data']['config']
  }
  if (nodeType === 'document_ref') {
    return {
      documentId: String(value.get('documentId') ?? ''),
      docType: value.get('docType'),
      version: Number(value.get('version') ?? 1),
    } as WorkflowCanvasNode['data']['config']
  }
  const note = value.get('note')
  const section = value.get('section')
  return {
    ...(origin ? { origin } : {}), ...(nodeType === 'flow_group' && Array.isArray(value.get('assetIds')) ? { assetIds: cloneJson(value.get('assetIds')) as string[] } : {}),
    ...(typeof note === 'string' ? { note } : {}),
    ...(isRecord(section) ? { section: cloneJson(section) } : {}),
  }
}

const writeMediaSlotsToYMap = (map: Y.Map<unknown>, slots: NodeMediaSlots | undefined): void => {
  const nextSlots = slots && typeof slots === 'object' ? slots as Record<string, unknown> : {}
  for (const key of Array.from(map.keys())) {
    if (!(key in nextSlots)) {
      map.delete(key)
    }
  }
  for (const [slot, items] of Object.entries(nextSlots)) {
    if (!Array.isArray(items)) {
      continue
    }
    const current = map.get(slot)
    let array: Y.Array<unknown>
    if (current instanceof Y.Array) {
      array = current
    } else {
      array = new Y.Array<unknown>()
      map.set(slot, array)
    }
    // Rewriting an unchanged list is not a no-op in Yjs: it deletes and reinserts every item, and
    // two writers doing that at once leave the list doubled.
    const next = items.map((item) => cloneJson(item))
    if (JSON.stringify(array.toArray()) !== JSON.stringify(next)) {
      replaceArray(array, next)
    }
  }
}

/**
 * A slot item's id is its identity. Two writers replacing the same slot list at once each insert
 * their copy and Yjs keeps both, so a merged list can hold an item twice; it is read once.
 */
const uniqueSlotItems = (items: readonly unknown[]): unknown[] => {
  const seen = new Set<string>()
  return items.filter((item) => {
    const id = isRecord(item) && typeof item.id === 'string' ? item.id : undefined
    if (id === undefined) return true
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

const mediaSlotsFromYValue = (value: unknown): NodeMediaSlots => {
  if (value instanceof Y.Map) {
    const slots: NodeMediaSlots = {}
    for (const [slot, items] of value.entries()) {
      if (items instanceof Y.Array) {
        slots[slot as keyof typeof slots] = uniqueSlotItems(items.toArray()).map((item) => cloneJson(item)) as never
      } else if (Array.isArray(items)) {
        slots[slot as keyof typeof slots] = uniqueSlotItems(items).map((item) => cloneJson(item)) as never
      }
    }
    return slots
  }
  return isRecord(value) ? cloneJson(value) as NodeMediaSlots : {}
}

const writeNodeDataToYMap = (map: Y.Map<unknown>, data: WorkflowCanvasNode['data']): void => {
  map.set('nodeType', data.nodeType)
  map.set('title', data.title)
  writeConfigToYMap(ensureYMap(map, 'config').yMap, data)

  if (data.nodeType === 'image_generation' || data.nodeType === 'video_generation') {
    if (data.mediaView) {
      map.set('mediaView', cloneJson(data.mediaView))
    } else {
      map.delete('mediaView')
    }
    writeMediaSlotsToYMap(ensureYMap(map, 'mediaSlots').yMap, data.mediaSlots ?? {})
    return
  }

  map.delete('mediaView')
  map.delete('mediaSlots')
}

const nodeDataFromYValue = (value: unknown): WorkflowCanvasNode['data'] | undefined => {
  if (!(value instanceof Y.Map)) {
    return isRecord(value) ? cloneJson(value) as WorkflowCanvasNode['data'] : undefined
  }
  const nodeType = value.get('nodeType')
  const title = value.get('title')
  if (typeof title !== 'string') {
    return undefined
  }
  if (nodeType === 'image_generation' || nodeType === 'video_generation') {
    const mediaView = value.get('mediaView')
    return {
      nodeType,
      title,
      config: configFromYValue(value.get('config'), nodeType) as Extract<WorkflowCanvasNode['data'], { nodeType: typeof nodeType }>['config'],
      ...(isRecord(mediaView) ? { mediaView: cloneJson(mediaView) } : {}),
      mediaSlots: mediaSlotsFromYValue(value.get('mediaSlots')),
    } as WorkflowCanvasNode['data']
  }
  if (nodeType === 'text' || nodeType === 'local_upload' || nodeType === 'flow_group' || nodeType === 'node_group' || nodeType === 'document_ref') {
    return {
      nodeType,
      title,
      config: configFromYValue(value.get('config'), nodeType),
    } as WorkflowCanvasNode['data']
  }
  return undefined
}

export const writeWorkflowNode = (
  nodes: Y.Map<unknown>,
  node: WorkflowCanvasNode,
): void => {
  const { yMap: nodeMap } = ensureYMap(nodes, node.id)
  nodeMap.set('id', node.id)
  nodeMap.set('type', node.type)
  writeNodeFrameToYMap(nodeMap, node)
  writeNodeDataToYMap(ensureYMap(nodeMap, 'data').yMap, node.data)
}

const corruptNodeMessage = (id: unknown, type: unknown, data: WorkflowCanvasNode['data'] | undefined): string =>
  `Corrupt workflow node in Y.Doc: id=${String(id)} type=${String(type)} data=${data ? 'ok' : 'invalid'}`

export const readWorkflowNodeFromYjs = (value: unknown): WorkflowCanvasNode | undefined => {
  if (!(value instanceof Y.Map)) {
    return isRecord(value) ? cloneJson(value) as WorkflowCanvasNode : undefined
  }
  const id = value.get('id')
  const type = value.get('type')
  const data = nodeDataFromYValue(value.get('data'))
  if (typeof id !== 'string' || typeof type !== 'string' || !data) {
    const message = corruptNodeMessage(id, type, data)
    if (process.env.NODE_ENV !== 'production') {
      throw new Error(message)
    }
    console.error(message)
    return undefined
  }
  return applyNodeFrame(
    {
      id,
      type: type as WorkflowCanvasNode['type'],
      position: { x: 0, y: 0 },
      data,
    },
    nodeFrameFromYMap(value),
  )
}

export const importWorkflowSnapshotToYDoc = (
  y: WorkflowYDocHandles,
  snapshot: Pick<WorkflowYjsExportSnapshot, 'edges' | 'nodes'> & { shotBindings?: ShotBindings | undefined },
  origin = 'mina-server-import',
): void => {
  y.ydoc.transact(() => {
    y.nodes.clear()
    y.nodeFrames.clear()
    for (const node of snapshot.nodes) {
      writeWorkflowNode(y.nodes, node)
      y.nodeFrames.set(node.id, nodeFrameFromNode(node))
    }
    replaceArray(y.nodeOrder, unique(snapshot.nodes.map((node) => node.id)))

    y.edges.clear()
    for (const edge of snapshot.edges) {
      y.edges.set(edge.id, edge)
    }
    replaceArray(y.edgeOrder, unique(snapshot.edges.map((edge) => edge.id)))

    y.shotBindings.clear()
    for (const [key, binding] of Object.entries(resolveShotBindings(snapshot.nodes, snapshot.shotBindings))) {
      y.shotBindings.set(key, cloneJson(binding))
    }
  }, origin)
}

const orderedValues = <TValue>(
  order: Y.Array<string>,
  values: Y.Map<unknown>,
): TValue[] => {
  const seen = new Set<string>()
  const ordered = unique(order.toArray())
    .flatMap((id) => {
      const value = values.get(id)
      if (!value) {
        return []
      }
      seen.add(id)
      return [value as TValue]
    })
  const missingFromOrder = Array.from(values.entries())
    .filter(([id, value]) => !seen.has(id) && Boolean(value))
    .map(([, value]) => value as TValue)
  return [...ordered, ...missingFromOrder]
}

const orderedNodes = (
  order: Y.Array<string>,
  values: Y.Map<unknown>,
): WorkflowCanvasNode[] => {
  const seen = new Set<string>()
  const ordered = unique(order.toArray())
    .flatMap((id) => {
      const node = readWorkflowNodeFromYjs(values.get(id))
      if (!node) {
        return []
      }
      seen.add(id)
      return [node]
    })
  const missingFromOrder = Array.from(values.entries())
    .filter(([id]) => !seen.has(id))
    .flatMap(([, value]) => {
      const node = readWorkflowNodeFromYjs(value)
      return node ? [node] : []
    })
  return [...ordered, ...missingFromOrder]
}

export const exportWorkflowSnapshotFromYDoc = (y: WorkflowYDocHandles): WorkflowYjsExportSnapshot => {
  const nodes = orderedNodes(y.nodeOrder, y.nodes)
    .map((node) => applyNodeFrame(node, y.nodeFrames.get(node.id)))
  const edges = orderedValues<WorkflowCanvasEdge>(y.edgeOrder, y.edges)
  return { edges, nodes, shotBindings: resolveShotBindings(nodes, y.shotBindings.toJSON()) }
}
