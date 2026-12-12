/**
 * The paths each media request of an API format goes to. A format is one wire protocol for one
 * model family — Volcengine Ark, Google GenAI, OpenAI Images — spoken by the vendor and by the
 * relays that copy it. The connection's address alone decides the server: an operation without a
 * path of its own keeps "address + the format's own path", and a relay that serves an operation
 * elsewhere names that path, taken from the root of the same host. `{model}` is the upstream model
 * name and `{id}` the task the upstream returned on submission.
 */
import { z } from 'zod'

export const PROVIDER_ENDPOINT_OPERATIONS = ['imageGeneration', 'imageEdit', 'videoCreate', 'videoQuery'] as const
export const ProviderEndpointOperationSchema = z.enum(PROVIDER_ENDPOINT_OPERATIONS)
export type ProviderEndpointOperation = z.infer<typeof ProviderEndpointOperationSchema>
export const MEDIA_API_FORMATS = ['volcengine-ark', 'google-genai', 'openai-images', 'mogu-openai', 'mogu-volcengine'] as const
export const MediaApiFormatSchema = z.enum(MEDIA_API_FORMATS)
export type MediaApiFormat = z.infer<typeof MediaApiFormatSchema>
export type EndpointCapability = 'image' | 'video'

/** Where each format is served by default: the vendor's API, or the relay that defined it. */
export const API_FORMAT_OFFICIAL_BASE_URLS: Record<MediaApiFormat, string> = {
  'google-genai': 'https://generativelanguage.googleapis.com',
  'volcengine-ark': 'https://ark.cn-beijing.volces.com/api/v3',
  'openai-images': 'https://api.openai.com/v1',
  'mogu-openai': 'https://751855.wengaocloud.com/v1',
  'mogu-volcengine': 'https://751855.wengaocloud.com/v1',
}

const OPENAI_IMAGE_OPERATIONS = {
  imageGeneration: { capability: 'image', path: '/images/generations' },
  imageEdit: { capability: 'image', path: '/images/edits' },
} as const

interface OperationSpec { capability: EndpointCapability; path: string }

/** Each format's operations in display order, with the path it serves them on below the address. */
export const apiFormatOperations: Record<MediaApiFormat, Partial<Record<ProviderEndpointOperation, OperationSpec>>> = {
  'volcengine-ark': {
    imageGeneration: { capability: 'image', path: '/images/generations' },
    videoCreate: { capability: 'video', path: '/contents/generations/tasks' },
    videoQuery: { capability: 'video', path: '/contents/generations/tasks/{id}' },
  },
  'openai-images': OPENAI_IMAGE_OPERATIONS,
  // 蘑菇云's GPT Image: OpenAI's paths and wire shape, with its own sizes, counts and URL answers.
  'mogu-openai': OPENAI_IMAGE_OPERATIONS,
  // 蘑菇云's Volcengine models: Seedream on Ark's image path, Seedance on its own video task API.
  'mogu-volcengine': {
    imageGeneration: { capability: 'image', path: '/images/generations' },
    videoCreate: { capability: 'video', path: '/videos/generations' },
    videoQuery: { capability: 'video', path: '/videos/generations/{id}' },
  },
  'google-genai': {
    imageGeneration: { capability: 'image', path: '/v1beta/models/{model}:generateContent' },
    videoCreate: { capability: 'video', path: '/v1beta/models/{model}:predictLongRunning' },
    videoQuery: { capability: 'video', path: '/v1beta/{id}' },
  },
}

/** The operations a connection can redirect; without a capability, every one the format has. */
export const endpointOperationsFor = (format: MediaApiFormat, capability?: EndpointCapability): ProviderEndpointOperation[] =>
  PROVIDER_ENDPOINT_OPERATIONS.filter((operation) => {
    const spec = apiFormatOperations[format][operation]
    return spec !== undefined && (capability === undefined || spec.capability === capability)
  })

const requiresTaskId = (operation: ProviderEndpointOperation): boolean => operation === 'videoQuery'

const PLACEHOLDER = /\{([^{}]*)\}/g
const PATH_SHAPE = /^\/[^?#\s]*$/

export type EndpointPathIssue = 'format' | 'placeholder' | 'id_required'

/** Why a path cannot serve this operation, or undefined when it can. */
export const endpointPathIssue = (operation: ProviderEndpointOperation, path: string): EndpointPathIssue | undefined => {
  if (!PATH_SHAPE.test(path)) return 'format'
  const names = [...path.matchAll(PLACEHOLDER)].map((match) => match[1])
  if (names.some((name) => name !== 'model' && !(name === 'id' && requiresTaskId(operation)))) return 'placeholder'
  if (/[{}]/.test(path.replace(PLACEHOLDER, ''))) return 'placeholder'
  if (requiresTaskId(operation) && !names.includes('id')) return 'id_required'
  return undefined
}

// Slashes survive so a Google operation name (`models/…/operations/…`) stays a path.
const encodePathValue = (value: string): string => value.split('/').map(encodeURIComponent).join('/')

/** Fills `{model}` and `{id}`; a placeholder without a value is a programming error. */
export const expandEndpointTemplate = (template: string, values: { model?: string; id?: string }): string =>
  template.replace(PLACEHOLDER, (_, name: string) => {
    const value = name === 'model' ? values.model : name === 'id' ? values.id : undefined
    if (value === undefined) throw new Error(`Endpoint placeholder {${name}} has no value.`)
    return encodePathValue(value)
  })

const parsed = (address: string): URL | undefined => {
  try { return new URL(address) } catch { return undefined }
}

const addressOrOfficial = (format: MediaApiFormat, baseUrl?: string): URL =>
  parsed(baseUrl?.trim() ?? '') ?? new URL(API_FORMAT_OFFICIAL_BASE_URLS[format])

/** The host an address sends to, as shown before a path field. */
export const endpointHost = (format: MediaApiFormat, baseUrl?: string): string => addressOrOfficial(format, baseUrl).host

/** The path an operation uses on the address's host when the connection names none. */
export const defaultEndpointPath = (format: MediaApiFormat, operation: ProviderEndpointOperation, baseUrl?: string): string =>
  `${addressOrOfficial(format, baseUrl).pathname.replace(/\/+$/, '')}${apiFormatOperations[format][operation]?.path ?? ''}`

/**
 * The address one request goes to: the connection's own path on the address's host, or the
 * address followed by the format's path. Placeholders are filled here.
 */
export const endpointUrl = (
  format: MediaApiFormat,
  operation: ProviderEndpointOperation,
  apiBaseUrl: string,
  endpoints: ProviderEndpoints | undefined,
  values: { model?: string; id?: string },
): string => {
  const base = apiBaseUrl.replace(/\/+$/, '')
  const custom = endpoints?.[operation]
  const template = custom ? `${new URL(base).origin}${custom}` : `${base}${apiFormatOperations[format][operation]?.path ?? ''}`
  return expandEndpointTemplate(template, values)
}

/**
 * The query path that usually follows a custom submission path: the task id appended to it, or,
 * for Google, the operation name under the same API version prefix.
 */
export const suggestedQueryEndpoint = (format: MediaApiFormat, createPath: string): string | undefined => {
  const create = createPath.trim().replace(/\/+$/, '')
  if (!create) return undefined
  if (format !== 'google-genai') return `${create}/{id}`
  const index = create.indexOf('/models/')
  return index > 0 ? `${create.slice(0, index)}/{id}` : undefined
}

export const ProviderEndpointsSchema = z.partialRecord(ProviderEndpointOperationSchema, z.string().trim().min(1).max(2_000))
export type ProviderEndpoints = z.infer<typeof ProviderEndpointsSchema>

export type ProviderEndpointsIssue = EndpointPathIssue | 'operation' | 'pair'

/**
 * Every problem with a format's paths, by operation. A submission path and its query path go
 * together: half of a relay's task API left on the format's own path cannot work.
 */
export const providerEndpointsIssues = (format: MediaApiFormat, endpoints: ProviderEndpoints): Partial<Record<ProviderEndpointOperation, ProviderEndpointsIssue>> => {
  const issues: Partial<Record<ProviderEndpointOperation, ProviderEndpointsIssue>> = {}
  for (const operation of PROVIDER_ENDPOINT_OPERATIONS) {
    const path = endpoints[operation]
    if (path === undefined) continue
    const issue = apiFormatOperations[format][operation] ? endpointPathIssue(operation, path) : 'operation'
    if (issue) issues[operation] = issue
  }
  if (Boolean(endpoints.videoCreate) !== Boolean(endpoints.videoQuery)) {
    const missing = endpoints.videoCreate ? 'videoQuery' : 'videoCreate'
    issues[missing] ??= 'pair'
  }
  return issues
}

const issueMessages: Record<ProviderEndpointsIssue, string> = {
  format: 'Enter a path starting with / and without a query string.',
  placeholder: 'Only {model}, and {id} on the query path, may appear in the path.',
  id_required: 'The query path must contain {id}.',
  operation: 'This API format has no such operation.',
  pair: 'Set the submission and query paths together.',
}

/** The paths of one format, checked as a whole. */
export const providerEndpointsSchema = (format: MediaApiFormat) => ProviderEndpointsSchema.superRefine((value, ctx) => {
  for (const [operation, issue] of Object.entries(providerEndpointsIssues(format, value))) {
    ctx.addIssue({ code: 'custom', path: [operation], message: issueMessages[issue] })
  }
})

/** Only the paths a connection of this capability uses; empty when none remain. */
export const endpointsForCapability = (format: MediaApiFormat, endpoints: ProviderEndpoints | undefined, capability?: EndpointCapability): ProviderEndpoints => {
  const operations = new Set(endpointOperationsFor(format, capability))
  return Object.fromEntries(Object.entries(endpoints ?? {}).filter(([operation, path]) =>
    path && operations.has(operation as ProviderEndpointOperation))) as ProviderEndpoints
}
