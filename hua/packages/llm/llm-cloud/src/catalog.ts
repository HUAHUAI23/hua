/** 从已验签的 `models` 目录读取云端对话模型（CLD-CLIENT §3.3）。 */

import type { CloudCatalogModel } from '@hua/connections'
import { z } from 'zod'
import type { CloudLlmCatalogModel } from './protocol.ts'

const count = z.int().positive()

/** 对话模型在目录通用字段之外使用的字段。其余字段忽略。 */
const llmModelsSchema = z.array(z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().exactOptional(),
  contextWindow: count.exactOptional(),
  defaultMaxTokens: count.exactOptional(),
  images: z.object({ maxImages: count, maxEdge: count, maxBytes: count }).exactOptional(),
}))

/**
 * 取出目录中的对话模型。重复的 ID 只保留第一个。
 * @param models - 已通过通用字段校验的全部模型。
 * @returns 对话模型；任一对话模型的字段无效时返回 `null`，由调用方保留上一份列表。
 */
export function readCloudLlmModels(models: readonly CloudCatalogModel[]): readonly CloudLlmCatalogModel[] | null {
  const parsed = llmModelsSchema.safeParse(models.filter(model => model.kind === 'llm'))
  if (!parsed.success) return null
  return [...new Map(parsed.data.toReversed().map(model => [model.id, model])).values()].toReversed()
}
