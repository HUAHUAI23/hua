import { z } from 'zod'

import { ChainKeySchema } from './chain.schemas'

const id = z.string().min(1)
type ContextSettingsLocale = 'en' | 'zh-Hans'

export const AgentHistoryModeSchema = z.enum(['inherit', 'enabled', 'disabled'])

export const AgentChainContextOverrideSchema = z.object({
  chainKey: ChainKeySchema,
  historyMode: AgentHistoryModeSchema.default('inherit'),
  historyMessageLimit: z.number().int().min(1).max(200).optional(),
})

export const AgentContextCompressionSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  thresholdCharacters: z.number().int().min(1_000).max(500_000).default(40_000),
  thresholdMessages: z.number().int().min(1).max(500).default(60),
  prompt: z.string().trim().min(1).max(50_000),
})

/**
 * How many project assets a production chain may see for one shot. The
 * ceiling is the largest reference capacity any current video model
 * offers, because a manifest entry the model cannot bind is wasted
 * prompt; the default matches a nine-reference model.
 */
export const DEFAULT_ASSET_CONTEXT_LIMIT = 9
export const MAX_ASSET_CONTEXT_LIMIT = 50
export const DEFAULT_VIDEO_FRAME_INTERVAL_SECONDS = 2
export const MIN_VIDEO_FRAME_INTERVAL_SECONDS = 1
export const MAX_VIDEO_FRAME_INTERVAL_SECONDS = 10

export const AgentVisualContextSettingsSchema = z.object({
  videoFrameIntervalSeconds: z.number().int()
    .min(MIN_VIDEO_FRAME_INTERVAL_SECONDS)
    .max(MAX_VIDEO_FRAME_INTERVAL_SECONDS)
    .default(DEFAULT_VIDEO_FRAME_INTERVAL_SECONDS),
})

export const AgentDefaultContextSettingsSchema = z.object({
  historyEnabled: z.boolean().default(true),
  historyMessageLimit: z.number().int().min(1).max(200).default(20),
  assetContextLimit: z.number().int().min(1).max(MAX_ASSET_CONTEXT_LIMIT).default(DEFAULT_ASSET_CONTEXT_LIMIT),
  visualContext: AgentVisualContextSettingsSchema.default({
    videoFrameIntervalSeconds: DEFAULT_VIDEO_FRAME_INTERVAL_SECONDS,
  }),
  compression: AgentContextCompressionSettingsSchema,
})

export const AgentContextSettingsSchema = z.object({
  id: id.optional(),
  accountId: id.optional(),
  defaults: AgentDefaultContextSettingsSchema,
  chainOverrides: z.array(AgentChainContextOverrideSchema),
  createdAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
})

export const UpsertAgentContextSettingsRequestSchema = z.object({
  defaults: AgentDefaultContextSettingsSchema,
  chainOverrides: z.array(AgentChainContextOverrideSchema).max(100),
})

export const AgentContextSettingsResponseSchema = z.object({
  item: AgentContextSettingsSchema,
})

export const defaultContextCompressionPrompt = `Summarize the earlier conversation for the next AI agent turn.

Preserve only information that can affect future responses:
- durable user goals and preferences
- project, story, character, style, and production facts
- decisions already made
- unresolved questions, blockers, and next steps
- important constraints, ids, filenames, refs, and exact user requirements

Do not include greetings, filler, duplicate wording, or transient tool chatter.
Do not invent details. If something is uncertain, mark it as uncertain.
Return a concise structured summary with these headings:

## Goals
## Decisions
## Project Facts
## User Preferences
## Open Questions
## Next Steps`

export const defaultZhHansContextCompressionPrompt = `为下一次 AI 代理响应总结更早的对话。

只保留会影响后续响应的信息：
- 持久的用户目标和偏好
- 项目、故事、角色、风格和生产制作事实
- 已经做出的决策
- 未解决的问题、阻塞点和下一步
- 重要约束、ID、文件名、引用和用户的精确要求

不要包含寒暄、填充内容、重复表述或临时工具过程噪音。
不要编造细节。如果某件事不确定，请明确标记为不确定。
返回简洁的结构化摘要，并使用以下标题：

## 目标
## 决策
## 项目事实
## 用户偏好
## 未决问题
## 下一步`

export const defaultContextCompressionPromptForLocale = (locale: ContextSettingsLocale): string =>
  locale === 'zh-Hans' ? defaultZhHansContextCompressionPrompt : defaultContextCompressionPrompt

export const getDefaultAgentContextSettings = (locale: ContextSettingsLocale = 'en'): AgentContextSettings => AgentContextSettingsSchema.parse({
  defaults: {
    historyEnabled: true,
    historyMessageLimit: 20,
    assetContextLimit: DEFAULT_ASSET_CONTEXT_LIMIT,
    visualContext: {
      videoFrameIntervalSeconds: DEFAULT_VIDEO_FRAME_INTERVAL_SECONDS,
    },
    compression: {
      enabled: false,
      thresholdCharacters: 40_000,
      thresholdMessages: 60,
      prompt: defaultContextCompressionPromptForLocale(locale),
    },
  },
  chainOverrides: [],
})

export type AgentChainContextOverride = z.infer<typeof AgentChainContextOverrideSchema>
export type AgentContextCompressionSettings = z.infer<typeof AgentContextCompressionSettingsSchema>
export type AgentContextSettings = z.infer<typeof AgentContextSettingsSchema>
export type AgentContextSettingsResponse = z.infer<typeof AgentContextSettingsResponseSchema>
export type AgentDefaultContextSettings = z.infer<typeof AgentDefaultContextSettingsSchema>
export type AgentHistoryMode = z.infer<typeof AgentHistoryModeSchema>
export type AgentVisualContextSettings = z.infer<typeof AgentVisualContextSettingsSchema>
export type UpsertAgentContextSettingsRequest = z.infer<typeof UpsertAgentContextSettingsRequestSchema>
