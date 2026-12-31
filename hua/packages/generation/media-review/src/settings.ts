/** 共享中转的表单数据。只有检查请求包含访问密钥。 */
import { z } from 'zod'
import presets from './presets.json' with { type: 'json' }

const style = z.enum(['virtual', 'path'])
const bucket = z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
  .refine(value => !/\.\.|\.-|-\.|^\d+\.\d+\.\d+\.\d+$/.test(value))
const endpoint = z.string().trim().max(1024).regex(/^https:\/\/(?:[a-zA-Z0-9.-]+|\[[\da-fA-F:]+\])(?::\d+)?\/?$/)
  .refine(value => !!URL.parse(value)).transform(value => new URL(value).origin)
const key = z.string().trim().min(1).max(512).regex(/^[!-~]+$/)
export const keys = z.strictObject({ accessKeyId: key.regex(/^[\w-]+$/), secretAccessKey: key })
export const destination = z.strictObject({
  endpoint, region: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,62}$/), bucket, style: style.default('virtual'),
})
export const relayInput = destination.extend(keys.shape)

/** @returns 地址模板与默认区域。用户仍可自定义全部字段。 */
export function relayPresets() {
  return z.array(z.object({ id: z.string(), endpoint: z.string(), region: z.string(), style })).parse(presets)
}

export interface Destination {
  endpoint: string
  region: string
  bucket: string
  style: 'virtual' | 'path'
}

export interface RelayInput {
  endpoint: string
  region: string
  bucket: string
  style?: 'virtual' | 'path'
  accessKeyId: string
  secretAccessKey: string
}
export type RelayWarning = 'private_network' | 'no_expiration'
export interface RelaySettings {
  presets: { id: string; endpoint: string; region: string; style: 'virtual' | 'path' }[]
  saved?: Destination
  warnings: RelayWarning[]
}
export type RelayFailure = 'endpoint' | 'credentials' | 'bucket' | 'permission' | 'read' | 'delete' | 'busy' | 'save'
export type RelayCheck = { ok: true; settings: RelaySettings } | { ok: false; failure: RelayFailure }
