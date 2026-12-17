import type { ImageModel, ImageTarget, ImageTask, RunImage } from '../types.ts'
import { isSettledGenTaskStatus, type GenTaskStatus, type NodeData } from '@hua/contracts'
import { newMediaObjectId, newNodeId, type CanvasId, type MediaObjectId, type NodeId } from '@hua/ids'
import type { Node } from '@xyflow/react'
import { collectValidatedModelParams, imageModelToParamsUi, validateModelParams } from './model-params.ts'

export type PreviewNode = Node<{ value: NodeData; status?: GenTaskStatus; progress?: number }, 'preview'> & { id: NodeId }
export interface Images {
  models(): Promise<ImageModel[]>
  run(input: RunImage): Promise<ImageTask>
  read(target: ImageTarget): Promise<ImageTask>
}

type ImageParams = Extract<NodeData, { nodeType: 'image_generation' }>['params']

export interface NodeActions {
  models: ImageModel[]
  validParams(model: string | undefined, params: ImageParams): boolean
  save(id: NodeId, value: NodeData): void
  run(id: NodeId, key: string): Promise<void>
  upload(id: NodeId, file: File, signal: AbortSignal): Promise<void>
  url(id: MediaObjectId, variant?: 'original' | 'thumb'): string | undefined
}

/** Previews own drafts and upload URLs. Closing one stops observation, never the persisted job. */
export class PreviewHost implements NodeActions {
  private readonly keys = new Set<string>()
  private readonly lifetime = new AbortController()
  readonly urls = new Map<MediaObjectId, string>()
  nodes: PreviewNode[] = []
  constructor(
    private canvasId: CanvasId, private publish: (nodes: PreviewNode[]) => void,
    readonly models: ImageModel[], private images: Images,
  ) {}

  add(nodeType: 'image_generation' | 'text' | 'local_upload', title: string) {
    const id = newNodeId()
    const value: NodeData = nodeType === 'image_generation'
      ? { nodeType, title, prompt: '', model: this.models[0]?.key, params: {}, mediaSlots: {}, mediaView: { versions: [] } }
      : nodeType === 'text' ? { nodeType, title, text: '' } : { nodeType, title }
    const n = this.nodes.length
    this.nodes = [...this.nodes, { id, type: 'preview', data: { value }, width: 242, height: 216,
      position: { x: 24 + n % 2 * 264, y: 90 + Math.floor(n / 2) * 238 } }]
    this.publish(this.nodes)
    return id
  }
  private patch(id: NodeId, data: PreviewNode['data']) {
    if (this.lifetime.signal.aborted) return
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
  validParams(model: string | undefined, params: ImageParams): boolean {
    const spec = this.models.find(item => item.key === model)
    return spec !== undefined && validateModelParams(params, imageModelToParamsUi(spec)).valid
  }
  url(id: MediaObjectId, variant: 'original' | 'thumb' = 'original') {
    const local = this.urls.get(id)
    if (local) return local
    const base = '/hua/media/' + encodeURIComponent(id)
    return variant === 'thumb' ? `${base}?v=thumb&rev=1` : base
  }

  async run(id: NodeId, key: string) {
    const data = this.nodes.find(node => node.id === id)?.data
    const signal = this.lifetime.signal
    if (signal.aborted || !data || data.value.nodeType !== 'image_generation' || this.keys.has(key)
      || (data.status && !isSettledGenTaskStatus(data.status))) return
    const value = data.value
    const { model, params, prompt } = value
    const spec = this.models.find(item => item.key === model)
    if (!prompt.trim() || !model || !spec || !validateModelParams(params, imageModelToParamsUi(spec)).valid) return
    this.keys.add(key)
    this.patch(id, { value, status: 'queued' })
    try {
      const canvasId = this.canvasId
      const validatedParams = collectValidatedModelParams(params, imageModelToParamsUi(spec))
      const { size, quality } = validatedParams
      let task = await this.images.run({
        canvasId,
        nodeId: id,
        key,
        model,
        prompt,
        ...(Object.keys(validatedParams).length > 0 && { params: validatedParams }),
        ...(typeof size === 'string' && { size }),
        ...(typeof quality === 'string' && { quality }),
      })
      while (!isSettledGenTaskStatus(task.status)) {
        signal.throwIfAborted()
        this.patch(id, { value, status: task.status })
        await new Promise<void>(resolve => setTimeout(resolve, 500))
        signal.throwIfAborted()
        task = await this.images.read({ canvasId, nodeId: id, taskId: task.id })
      }
      if (task.status !== 'succeeded') {
        this.patch(id, { value, status: task.status })
        return
      }
      const versions = [...value.mediaView.versions, { taskId: task.id, mediaIds: task.mediaIds }]
      this.patch(id, { status: task.status, value: { ...value, mediaView: { versions, selected: { taskId: task.id, index: 0 } } } })
    } catch {
      this.patch(id, { value, status: 'unknown' })
    }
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
      if (this.lifetime.signal.aborted) return
      const mediaObjectId = newMediaObjectId()
      this.urls.set(mediaObjectId, URL.createObjectURL(file))
      this.save(id, { ...value, media: { mediaObjectId, name: file.name, mimeType: file.type, kind: 'image' } })
    } catch (error) {
      this.patch(id, { value })
      throw error
    }
  }
  dispose() {
    this.lifetime.abort()
    for (const url of this.urls.values()) URL.revokeObjectURL(url)
    this.urls.clear()
  }
}
