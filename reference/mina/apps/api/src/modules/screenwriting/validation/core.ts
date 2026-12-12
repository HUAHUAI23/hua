// 确定性检查公共类型与稳定序列化；所有依赖通过显式快照传入。
import { createHash } from 'node:crypto'

import type { ScriptCheckWhen,ScriptDocumentType } from '@mina/contracts/modules/screenwriting'

export interface ValidationDocument {
  contentFormat?: 'freeform' | undefined
  bodySectionId?: string | undefined
  id: string
  docType: ScriptDocumentType
  content: string
  revision: number
  episodeNumber?: number | undefined
}
export interface ValidationContext {
  accountId: string
  locale: 'zh-Hans' | 'en'
  when: ScriptCheckWhen
  step: number
  documents: ValidationDocument[]
  // facts只能由已确认配置/依赖派生，不能从待评正文读取关闭条件。
  facts: Record<string, string | number | boolean | null>
}
export const stableCheckJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableCheckJson).join(',')}]`
  const entries = Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableCheckJson(item)}`).join(',')}}`
}
export const checkHash = (value: unknown): string => createHash('sha256').update(stableCheckJson(value)).digest('hex')
