import { ModelKeySchema, TaskOriginSchema, type GenTaskStatus, type NodeData, type TaskOrigin } from '@hua/contracts'
import { newGenTaskId, newMediaObjectId, newNodeId, type CanvasId, type MediaObjectId, type NodeId } from '@hua/ids'
import type { Node } from '@xyflow/react'

export type PreviewNode = Node<{ value: NodeData; status?: GenTaskStatus; progress?: number }, 'preview'> & { id: NodeId }
export type Field = { key: 'ratio' | 'steps' | 'seed' | 'enhance' | 'negative'; kind: 'number' | 'slider'; min: number; max: number; initial: number; advanced?: boolean }
  | { key: 'ratio' | 'steps' | 'seed' | 'enhance' | 'negative'; kind: 'select'; options: string[]; initial: string; advanced?: boolean }
  | { key: 'ratio' | 'steps' | 'seed' | 'enhance' | 'negative'; kind: 'boolean'; initial: boolean; advanced?: boolean }
  | { key: 'ratio' | 'steps' | 'seed' | 'enhance' | 'negative'; kind: 'text'; initial: string; advanced?: boolean }
export interface Spec { key: string; fields: Field[] }
type ImageParams = Extract<NodeData, { nodeType: 'image_generation' }>['params']

export interface NodeActions {
  models: Spec[]
  validField(field: Field, value: unknown): boolean
  validParams(model: string | undefined, params: ImageParams): boolean
  save(id: NodeId, value: NodeData): void
  run(id: NodeId, key: string): Promise<void>
  upload(id: NodeId, file: File, signal: AbortSignal): Promise<void>
  url(id: MediaObjectId): string | undefined
}

const wait = () => new Promise<void>(resolve => setTimeout(resolve, 180))

/** In-memory preview only. Each canvas owns its tasks and object URLs. */
export class PreviewHost implements NodeActions {
  readonly models: [Spec, ...Spec[]] = [
    { key: 'Studio', fields: [
      { key: 'ratio', kind: 'select', options: ['1:1', '3:2', '9:16'], initial: '1:1' },
      { key: 'steps', kind: 'slider', min: 1, max: 50, initial: 20 },
      { key: 'seed', kind: 'number', min: 0, max: 999999, initial: 0, advanced: true },
      { key: 'enhance', kind: 'boolean', initial: false, advanced: true },
      { key: 'negative', kind: 'text', initial: '', advanced: true },
    ] },
    { key: 'Quick', fields: [{ key: 'ratio', kind: 'select', options: ['1:1', '16:9'], initial: '16:9' }] },
  ]
  readonly tasks = new Map<string, TaskOrigin>()
  readonly urls = new Map<MediaObjectId, string>()
  nodes: PreviewNode[] = []
  failNext = false
  private active = true
  constructor(private canvasId: CanvasId, private publish: (nodes: PreviewNode[]) => void) {}

  add(nodeType: NodeData['nodeType'], title: string) {
    const id = newNodeId()
    const value: NodeData = nodeType === 'image_generation'
      ? { nodeType, title, prompt: '', model: ModelKeySchema.parse(this.models[0].key), params: {}, mediaSlots: {}, mediaView: { versions: [] } }
      : nodeType === 'text' ? { nodeType, title, text: '' } : { nodeType, title }
    const n = this.nodes.length
    this.nodes = [...this.nodes, { id, type: 'preview', data: { value }, width: 242, height: 216,
      position: { x: 24 + n % 2 * 264, y: 90 + Math.floor(n / 2) * 238 } }]
    this.publish(this.nodes)
    return id
  }
  private patch(id: NodeId, data: PreviewNode['data']) {
    if (!this.active) return
    this.nodes = this.nodes.map(node => node.id === id ? { ...node, data } : node)
    this.publish(this.nodes)
  }
  save(id: NodeId, value: NodeData) {
    const previous = this.nodes.find(node => node.id === id)?.data.value
    if (previous?.nodeType === 'local_upload' && value.nodeType === 'local_upload') {
      const oldId = previous.media?.mediaObjectId
      if (oldId && oldId !== value.media?.mediaObjectId) {
        const oldUrl = this.urls.get(oldId)
        if (oldUrl) URL.revokeObjectURL(oldUrl)
        this.urls.delete(oldId)
      }
    }
    this.patch(id, { value })
  }
  validField(field: Field, value: unknown): boolean {
    if (field.kind === 'number' || field.kind === 'slider') {
      return typeof value === 'number' && Number.isFinite(value) && value >= field.min && value <= field.max
    }
    if (field.kind === 'select') return typeof value === 'string' && field.options.includes(value)
    if (field.kind === 'boolean') return typeof value === 'boolean'
    return typeof value === 'string'
  }
  validParams(model: string | undefined, params: ImageParams): boolean {
    const spec = this.models.find(item => item.key === model)
    return spec !== undefined && spec.fields.every(field => this.validField(field, params[field.key] ?? field.initial))
  }
  url(id: MediaObjectId) { return this.urls.get(id) }
  async run(id: NodeId, key: string) {
    const data = this.nodes.find(node => node.id === id)?.data
    if (!data || data.value.nodeType !== 'image_generation' || !data.value.prompt.trim() || this.tasks.has(key)
      || data.status === 'running' || data.status === 'queued' || !this.validParams(data.value.model, data.value.params)) return
    const value = data.value
    this.tasks.set(key, TaskOriginSchema.parse({ kind: 'canvas_node', canvasId: this.canvasId, nodeId: id, initiator: { author: 'person' } }))
    const fail = this.failNext
    this.failNext = false
    this.patch(id, { value, status: 'queued' })
    await wait()
    this.patch(id, { value, status: 'running' })
    await wait()
    if (!this.active) return
    if (fail) {
      this.patch(id, { value, status: 'failed' })
      return
    }
    const taskId = newGenTaskId()
    const media = newMediaObjectId()
    const hue = (value.mediaView.versions.length * 61 + 208) % 360
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 220"><rect width="360" height="220" fill="hsl(${hue},55%,79%)"/><circle cx="245" cy="78" r="39" fill="#fff3ce"/><path d="M0 154 Q100 52 210 153 T400 110 V220 H0" fill="#526b80"/><path d="M0 182 Q90 216 230 157 T400 189 V220 H0" fill="#263c53"/></svg>`
    this.urls.set(media, URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })))
    const versions = [...value.mediaView.versions, { taskId, mediaIds: [media] }]
    this.patch(id, { status: 'succeeded', value: { ...value, mediaView: { versions, selected: { taskId, index: 0 } } } })
  }
  async upload(id: NodeId, file: File, signal: AbortSignal) {
    const value = this.nodes.find(node => node.id === id)?.data.value
    if (value?.nodeType !== 'local_upload') return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('format')
    try {
      this.patch(id, { value, progress: 0 })
      const bitmap = await createImageBitmap(file)
      bitmap.close()
      signal.throwIfAborted()
      this.patch(id, { value, progress: 75 })
      await wait()
      signal.throwIfAborted()
      if (!this.active) return
      const mediaObjectId = newMediaObjectId()
      this.urls.set(mediaObjectId, URL.createObjectURL(file))
      this.save(id, { ...value, media: { mediaObjectId, name: file.name, mimeType: file.type, kind: 'image' } })
    } catch (error) {
      this.patch(id, { value })
      throw error
    }
  }
  dispose() {
    this.active = false
    for (const url of this.urls.values()) URL.revokeObjectURL(url)
    this.urls.clear()
  }
}
