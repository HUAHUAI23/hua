import { create } from 'zustand'
import { toast } from 'sonner'
import type { LocalUploadNodeConfig } from '@mina/contracts/modules/canvas'
import type { WebMessages } from '../../../lib/i18n-messages'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { uploadMediaObject } from '../api/media-mutations'
import { useCanvasStore } from '../store/canvas-store'
import { canEditActiveCanvas } from '../store/canvas-permissions-store'

export const isLocalMediaFile = (file: File): boolean => /^(image|video)\//.test(file.type)
export const localMediaKind = (file: File): 'image' | 'video' => file.type.startsWith('video/') ? 'video' : 'image'

type Dimensions = Pick<LocalUploadNodeConfig, 'width' | 'height' | 'durationSeconds'>
export interface LocalMediaUpload {
  file: File
  previewUrl: string
  status: 'queued' | 'uploading' | 'processing' | 'failed'
  percent: number
  dimensions: Dimensions
  error?: string
}
interface UploadJob {
  nodeId: string
  workflowId: string
  file: File
  previewUrl: string
  controller: AbortController
  messages: WebMessages
  committedMediaId?: string
}

/** Uploads outlive virtualized node components; only document removal cancels them. */
export const useLocalMediaUploadStore = create<{ byNodeId: Record<string, LocalMediaUpload> }>(() => ({ byNodeId: {} }))
const jobs = new Map<string, UploadJob>()
const queue: UploadJob[] = []
let active = 0

const update = (id: string, patch: Partial<LocalMediaUpload>) => {
  useLocalMediaUploadStore.setState(state => {
    const current = state.byNodeId[id]
    return current ? { byNodeId: { ...state.byNodeId, [id]: { ...current, ...patch } } } : state
  })
}

export function clearLocalMediaUpload(nodeId: string): void {
  const job = jobs.get(nodeId)
  if (job) {
    jobs.delete(nodeId)
    job.controller.abort()
    URL.revokeObjectURL(job.previewUrl)
  }
  useLocalMediaUploadStore.setState(state => {
    const { [nodeId]: _removed, ...rest } = state.byNodeId
    return { byNodeId: rest }
  })
}

export function reconcileLocalMediaUploads(): void {
  const canvas = useCanvasStore.getState()
  for (const [id, job] of jobs) {
    const node = canvas.nodes.find(node => node.id === id)
    if (job.workflowId !== canvas.workflowId || !node ||
      (job.committedMediaId && node.data.nodeType === 'local_upload' && node.data.config.mediaObjectId === job.committedMediaId)) {
      clearLocalMediaUpload(id)
    }
  }
}

export function startLocalMediaUpload(nodeId: string, file: File, m: WebMessages, maxBytes?: number): boolean {
  if (!canEditActiveCanvas()) return false
  if (!isLocalMediaFile(file)) { toast.error(m.workflow_canvas_local_upload_unsupported()); return false }
  if (maxBytes && file.size > maxBytes) {
    toast.error(m.workflow_canvas_local_upload_too_large({ size: formatUploadBytes(maxBytes) }))
    return false
  }
  const canvas = useCanvasStore.getState()
  const node = canvas.nodes.find(node => node.id === nodeId)
  if (node?.data.nodeType !== 'local_upload') return false
  const current = useLocalMediaUploadStore.getState().byNodeId[nodeId]
  if (current && current.status !== 'failed') return false
  if (node.data.config.kind && node.data.config.kind !== localMediaKind(file) && canvas.edges.some(edge => edge.source === nodeId)) {
    toast.error(m.workflow_canvas_local_upload_connected_kind())
    return false
  }
  clearLocalMediaUpload(nodeId)
  const previewUrl = URL.createObjectURL(file)
  const job: UploadJob = { nodeId, workflowId: canvas.workflowId, file, previewUrl, controller: new AbortController(), messages: m }
  jobs.set(nodeId, job)
  useLocalMediaUploadStore.setState(state => ({ byNodeId: { ...state.byNodeId,
    [nodeId]: { file, previewUrl, status: 'queued', percent: 0, dimensions: {} },
  } }))
  queue.push(job)
  drain()
  return true
}

function drain(): void {
  while (active < 3 && queue.length) {
    const job = queue.shift()!
    if (jobs.get(job.nodeId) !== job) continue
    active++
    void run(job).finally(() => { active--; drain() })
  }
}

async function run(job: UploadJob): Promise<void> {
  const { nodeId, file, messages: m, controller } = job
  const currentNode = () => {
    const canvas = useCanvasStore.getState()
    if (jobs.get(nodeId) !== job || canvas.workflowId !== job.workflowId || !canEditActiveCanvas()) return undefined
    return canvas.nodes.find(node => node.id === nodeId)
  }
  try {
    update(nodeId, { status: 'uploading' })
    const dimensions = await readLocalDimensions(job.previewUrl, localMediaKind(file), controller.signal)
    controller.signal.throwIfAborted()
    if (!currentNode()) { clearLocalMediaUpload(nodeId); return }
    update(nodeId, { dimensions })
    const { item } = await uploadMediaObject(file, {
      workflowId: job.workflowId,
      signal: controller.signal,
      onProgress: percent => update(nodeId, { percent, status: percent >= 100 ? 'processing' : 'uploading' }),
    })
    const node = currentNode()
    if (node?.data.nodeType !== 'local_upload') { clearLocalMediaUpload(nodeId); return }
    if (item.kind !== 'image' && item.kind !== 'video') throw new Error(m.workflow_canvas_local_upload_unsupported())
    const connected = useCanvasStore.getState().edges.some(edge => edge.source === nodeId)
    // Recheck after awaiting: collaborators may have connected the node during upload.
    if (connected && node.data.config.kind && node.data.config.kind !== item.kind) throw new Error(m.workflow_canvas_local_upload_connected_kind())
    const replacing = Boolean(node.data.config.mediaObjectId)
    job.committedMediaId = item.id
    useCanvasStore.getState().setLocalUploadMedia(nodeId, {
      mediaObjectId: item.id, kind: item.kind, mimeType: item.mimeType ?? file.type, name: file.name,
      ...dimensions,
      ...(item.width && item.height ? { width: item.width, height: item.height } : {}),
      ...(item.durationSeconds !== undefined ? { durationSeconds: item.durationSeconds } : {}),
    })
    // Keep the local preview until the document projection contains the server
    // resource; dropping it earlier produces an empty frame between the two.
    reconcileLocalMediaUploads()
    if (replacing && connected) toast.success(m.workflow_canvas_local_upload_references_updated())
  } catch (cause) {
    if (controller.signal.aborted || jobs.get(nodeId) !== job) return
    const error = cause instanceof ApiClientError || !(cause instanceof TypeError)
      ? getErrorMessage(cause, m.workflow_canvas_local_upload_failed()) : m.workflow_canvas_local_upload_failed()
    update(nodeId, { status: 'failed', error })
  }
}

function readLocalDimensions(url: string, kind: 'image' | 'video', signal: AbortSignal): Promise<Dimensions> {
  return new Promise(resolve => {
    const element = kind === 'image' ? new Image() : document.createElement('video')
    const finish = (result: Dimensions = {}) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      element.onload = null
      element.onerror = null
      element.onloadedmetadata = null
      element.removeAttribute('src')
      if (element instanceof HTMLVideoElement) element.load()
      resolve(result)
    }
    const abort = () => finish()
    const timer = window.setTimeout(() => finish(), 3000)
    signal.addEventListener('abort', abort, { once: true })
    const loaded = () => {
      const video = element instanceof HTMLVideoElement ? element : undefined
      const width = video ? video.videoWidth : (element as HTMLImageElement).naturalWidth
      const height = video ? video.videoHeight : (element as HTMLImageElement).naturalHeight
      finish({ ...(width > 0 && height > 0 ? { width, height } : {}),
        ...(video && Number.isFinite(video.duration) ? { durationSeconds: video.duration } : {}) })
    }
    element.onload = loaded
    element.onloadedmetadata = loaded
    element.onerror = () => finish()
    if (element instanceof HTMLVideoElement) element.preload = 'metadata'
    element.src = url
  })
}

export const formatUploadBytes = (bytes: number): string => {
  const unit = Math.min(3, Math.max(0, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024))))
  return `${Number((bytes / 1024 ** unit).toFixed(1))} ${['B', 'KB', 'MB', 'GB'][unit]}`
}
