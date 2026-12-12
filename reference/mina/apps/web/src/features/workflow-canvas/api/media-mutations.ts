import {
  CreatePresignedMediaUploadResponseSchema,
  MediaObjectResponseSchema,
  MediaUploadPolicySchema,
  type CreateMediaObjectInput,
  type MediaObjectResponse,
} from '@mina/contracts/modules/media/media-object'

import { apiClient, getApiClientHeaders } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'
import { webEnv } from '../../../config/env'

export const getMediaUploadPolicy = async () =>
  readJson(await apiClient.api['media-upload-policy'].$get(), MediaUploadPolicySchema)

export const uploadMediaObject = async (
  file: File,
  options: Partial<Pick<CreateMediaObjectInput, 'purpose' | 'retention'>> & {
    workflowId?: string | undefined
    signal?: AbortSignal | undefined
    onProgress?: ((percent: number) => void) | undefined
  } = {},
): Promise<MediaObjectResponse> => {
  if (options.onProgress || options.signal) {
    options.signal?.throwIfAborted()
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      const abort = () => xhr.abort()
      const cleanup = () => options.signal?.removeEventListener('abort', abort)
      xhr.open('POST', `${webEnv.apiBaseUrl.replace(/\/$/, '')}/api/media-objects`)
      xhr.withCredentials = true
      for (const [name, value] of Object.entries(getApiClientHeaders())) xhr.setRequestHeader(name, value)
      if (options.workflowId) xhr.setRequestHeader('X-Mina-Workflow-Id', options.workflowId)
      xhr.upload.onprogress = event => {
        if (event.lengthComputable) options.onProgress?.(Math.round(event.loaded / event.total * 100))
      }
      xhr.onload = () => {
        cleanup()
        void readJson(new Response(xhr.responseText, { status: xhr.status }), MediaObjectResponseSchema).then(resolve, reject)
      }
      xhr.onerror = () => { cleanup(); reject(new TypeError('Network request failed.')) }
      xhr.onabort = () => { cleanup(); reject(new DOMException('Upload aborted.', 'AbortError')) }
      options.signal?.addEventListener('abort', abort, { once: true })
      const form = new FormData()
      form.append('file', file)
      form.append('purpose', options.purpose ?? 'workflow_slot')
      form.append('retention', options.retention ?? 'project_scoped')
      if (options.workflowId) form.append('workflowId', options.workflowId)
      xhr.send(form)
    })
  }
  const response = await apiClient.api['media-objects'].$post({
    form: {
      file,
      purpose: options.purpose ?? 'workflow_slot',
      retention: options.retention ?? 'project_scoped',
      // In a shared canvas this homes the upload on the owner account so every
      // collaborator can see it; omitted elsewhere (uploader-owned).
      ...(options.workflowId ? { workflowId: options.workflowId } : {}),
    },
    header: {
      ...(options.workflowId ? { 'X-Mina-Workflow-Id': options.workflowId } : {}),
    },
  })
  return readJson(response, MediaObjectResponseSchema)
}

/**
 * A large video goes straight to storage: the API signs an upload, the browser puts the file, the
 * API checks it arrived. Where storage refuses a browser upload (no CORS rule for PUT), a file
 * within the ordinary upload ceiling falls back to the multipart route.
 */
export const uploadLargeMedia = async (
  file: File,
  options: { kind: 'video'; purpose: CreateMediaObjectInput['purpose']; retention?: CreateMediaObjectInput['retention']; onProgress?: (percent: number) => void },
): Promise<MediaObjectResponse> => {
  const presigned = await readJson(await apiClient.api['media-objects']['presigned-upload'].$post({ json: {
    kind: options.kind, mimeType: file.type || 'video/mp4', byteSize: file.size, purpose: options.purpose, retention: options.retention ?? 'project_scoped',
  } }), CreatePresignedMediaUploadResponseSchema)
  const put = await new Promise<boolean>((resolve) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', presigned.uploadUrl)
    if (file.type) xhr.setRequestHeader('Content-Type', file.type)
    xhr.upload.onprogress = event => { if (event.lengthComputable) options.onProgress?.(Math.round(event.loaded / event.total * 100)) }
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300)
    xhr.onerror = () => resolve(false)
    xhr.send(file)
  })
  if (!put) {
    const policy = await getMediaUploadPolicy().catch(() => undefined)
    if (policy && file.size <= policy.maxBytes) return uploadMediaObject(file, { purpose: options.purpose, ...(options.retention ? { retention: options.retention } : {}), ...(options.onProgress ? { onProgress: options.onProgress } : {}) })
    throw new Error('Storage did not accept a direct upload of this file.')
  }
  return readJson(await apiClient.api['media-objects'][':id']['complete-upload'].$post({ param: { id: presigned.item.id }, json: { storageKey: presigned.storageKey } }), MediaObjectResponseSchema)
}
