/** assets_extract 链的输出协议 Zod schema，移植并精简自 mina 的 assets/extract/asset-facts.ts。 */
import { z } from 'zod'

/** 单次资产抽取最多允许返回的资产条目数。 */
export const MAX_EXTRACTION_ASSETS = 80

/** 单个资产最多允许声明的状态变体数。 */
export const MAX_EXTRACTION_STATES = 80

/** 单次资产抽取最多允许返回的待确认不确定项数。 */
export const MAX_EXTRACTION_UNRESOLVED = 40

/** 单个持续外观状态的协议结构。 */
export const AssetExtractionStateSchema = z.strictObject({
  key: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(10_000).optional(),
  inheritsFrom: z.string().trim().max(160).optional(),
  excerpt: z.string().trim().min(1).max(8_000).optional(),
})

/** 单个抽取身份（角色、场景或道具）的协议结构。 */
export const AssetExtractionItemSchema = z.strictObject({
  ref: z.string().trim().min(1).max(160),
  assetType: z.enum(['character', 'scene', 'prop']),
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(10_000),
  evidence: z.string().trim().min(1).max(4_000).optional(),
  aliases: z.array(z.string().trim().min(1).max(160)).max(80).default([]),
  states: z.array(AssetExtractionStateSchema).max(MAX_EXTRACTION_STATES).default([]),
})

/** assets_extract 链模型输出的顶层协议。 */
export const AssetExtractionOutputSchema = z.strictObject({
  assets: z.array(AssetExtractionItemSchema).max(MAX_EXTRACTION_ASSETS),
  unresolved: z.array(z.string().trim().min(1).max(300)).max(MAX_EXTRACTION_UNRESOLVED).default([]),
})

/** 单个状态变体的抽取结果。 */
export type AssetExtractionState = z.infer<typeof AssetExtractionStateSchema>

/** 单个资产条目的抽取结果。 */
export type AssetExtractionItem = z.infer<typeof AssetExtractionItemSchema>

/** 通过协议结构校验的资产抽取顶层对象。 */
export type AssetExtractionOutput = z.infer<typeof AssetExtractionOutputSchema>
