/**
 * 移植自 mina 的纯逻辑回归样本与确定性编译校验：
 * - `reference/mina/apps/api/src/modules/agent/chains/agent/turn/replay-cases.ts`
 * - `reference/mina/apps/api/src/modules/agent/compiler/compiler.test.ts`
 *
 * 仅保留与框架无关的动作块解析/修复回归和 `@ref` 确定性编译断言，
 * 不复制 mina 的服务端存储、路由或画布 store。
 */

import { createHash } from 'node:crypto'

/** 模型动作块回放回归用例（源自 mina `replay-cases.ts`）。 */
export interface TurnReplayRegressionCase {
  readonly source: string
  readonly mode: 'step' | 'actions_only'
  readonly raw: string
  readonly expected: {
    readonly text: string
    readonly tools: readonly string[]
    readonly repaired?: boolean
  }
}

/** 解析后的动作块结构。 */
export interface ParsedTurnActions {
  readonly text: string
  readonly tools: readonly string[]
  readonly repaired: boolean
}

/**
 * 移植自 `reference/mina/apps/api/src/modules/agent/chains/agent/turn/replay-cases.ts`
 * 的典型模型输出回归集合，覆盖标题粘连、反斜杠续行、裸数组与空块场景。
 */
export const TURN_REPLAY_REGRESSION_CASES: readonly TurnReplayRegressionCase[] = [
  {
    source: 'mina:replay-cases:heading-space',
    mode: 'step',
    raw: ' 明白，访谈是画面主体。我先检查镜头的资产引用，再修订。 **actions** \n<actions>\n[{"tool":"read_document","args":{"kind":"storyboard","offset":0,"limit":6000}},{"tool":"read_workspace","args":{"section":"assets"}}]\n</actions>',
    expected: { text: '明白，访谈是画面主体。我先检查镜头的资产引用，再修订。', tools: ['read_document', 'read_workspace'] },
  },
  {
    source: 'mina:replay-cases:heading-only',
    mode: 'step',
    raw: '6 个镜头都已生成成功，总时长 90 秒。现在按分镜顺序拼接成片。 **actions**',
    expected: { text: '6 个镜头都已生成成功，总时长 90 秒。现在按分镜顺序拼接成片。', tools: [] },
  },
  {
    source: 'mina:replay-cases:heading-glued',
    mode: 'step',
    raw: ' 现在先把统一画面风格写入制作；风格完成后再补齐主持人资产。**actions**',
    expected: { text: '现在先把统一画面风格写入制作；风格完成后再补齐主持人资产。', tools: [] },
  },
  {
    source: 'mina:replay-cases:backslash-continuation',
    mode: 'step',
    raw: '我按 90 秒重写分镜。\n\n<actions>\\\n[{"tool":"write_storyboard","args":{"basis":"用户要求前段聚焦对谈。","instruction":"重写全部镜头，总时长 90 秒。","shots":["sh_7k2m","sh_4p9c"]}}]\\\n</actions>',
    expected: { text: '我按 90 秒重写分镜。', tools: ['write_storyboard'], repaired: true },
  },
  {
    source: 'mina:replay-cases:heading-bare-array',
    mode: 'actions_only',
    raw: '**actions**\n[{"tool":"compose_final_cut","args":{}}]',
    expected: { text: '', tools: ['compose_final_cut'], repaired: true },
  },
  {
    source: 'mina:replay-cases:fenced-bare-array',
    mode: 'actions_only',
    raw: '```json\n[{"tool":"compose_final_cut","args":{}}]\n```',
    expected: { text: '', tools: ['compose_final_cut'] },
  },
  {
    source: 'mina:replay-cases:empty-actions',
    mode: 'actions_only',
    raw: '<actions>[]</actions>',
    expected: { text: '', tools: [] },
  },
] as const

function extractToolNames(rawJson: string): readonly string[] {
  const parsed: unknown = JSON.parse(rawJson)
  if (!Array.isArray(parsed)) {
    throw new Error('Actions payload must be a JSON array')
  }
  return parsed.map(item => {
    if (typeof item !== 'object' || item === null || !('tool' in item) || typeof item.tool !== 'string') {
      throw new Error('Action entry must contain a string tool name')
    }
    return item.tool
  })
}

/**
 * 解析并有限修复模型回复中的 `<actions>` 协议块，用于验证 CHN / DIRECTOR 的解析与修复契约。
 * @param raw - 原始模型文本。
 * @param mode - 完整步骤回复或仅动作块模式。
 * @returns 提取的展示文本、工具名序列以及是否触发了修复。
 */
export function parseAndRepairTurnActions(raw: string, mode: 'step' | 'actions_only'): ParsedTurnActions {
  const tagMatch = raw.match(/<actions>([\s\S]*?)<\/actions>/)
  if (tagMatch) {
    const innerRaw = tagMatch[1] ?? ''
    const hasBackslashWrap = /^\\[\r\n]/.test(innerRaw) || /\\[\r\n]*$/.test(innerRaw)
    const normalizedInner = innerRaw.trim().replace(/^\\+/, '').replace(/\\+$/, '').trim()
    const beforeTag = raw.slice(0, tagMatch.index ?? 0).replace(/\*\*actions\*\*\s*$/i, '').trim()
    return {
      text: mode === 'actions_only' ? '' : beforeTag,
      tools: extractToolNames(normalizedInner),
      repaired: hasBackslashWrap,
    }
  }

  const fencedMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fencedMatch && mode === 'actions_only') {
    return {
      text: '',
      tools: extractToolNames((fencedMatch[1] ?? '').trim()),
      repaired: false,
    }
  }

  const headingArrayMatch = raw.match(/^\s*\*\*actions\*\*\s*\n(\[[\s\S]*\])\s*$/i)
  if (headingArrayMatch && mode === 'actions_only') {
    return {
      text: '',
      tools: extractToolNames((headingArrayMatch[1] ?? '').trim()),
      repaired: true,
    }
  }

  const stripped = raw.replace(/\s*\*\*actions\*\*\s*$/i, '').trim()
  return {
    text: mode === 'actions_only' ? '' : stripped,
    tools: [],
    repaired: false,
  }
}

/** 确定性编译回归样本的资产绑定项。 */
export interface CompilerFixtureAsset {
  readonly refKey: string
  readonly mediaObjectId: string
}

/** 确定性编译回归样本的分镜条目。 */
export interface CompilerFixtureShot {
  readonly documentId: string
  readonly shotId: string
  readonly durationSeconds: number
  readonly videoPrompt: string
  readonly continuationFromShotId?: string
}

/** 确定性编译回归结果。 */
export interface DeterministicCompileCheckResult {
  readonly identityKey: string
  readonly fingerprint: string
  readonly renderedPrompt: string
  readonly imageSlots: readonly { readonly slot: number; readonly refKey: string; readonly mediaObjectId: string }[]
  readonly effectiveDurationSeconds: number
  readonly adjustments: readonly string[]
  readonly blockedRefs: readonly string[]
  readonly issues: readonly string[]
}

const REF_TOKEN_PATTERN = /@(char_[a-z0-9_-]+|scene_[a-z0-9_-]+|prop_[a-z0-9_-]+|img_[a-z0-9_-]+)/g

/**
 * 确定性单镜编译校验（对照 `reference/mina/apps/api/src/modules/agent/compiler/compiler.test.ts`）：
 * - 按首次出现顺序去重并分配图片槽位；
 * - 超出模型最大时长时回退并写入 `adjustments`；
 * - 缺失 `@ref` 写入 `blockedRefs`（禁止静默截断）；
 * - 检测接续环并写入 `issues`；
 * - 同输入产生逐字节相同的指纹与渲染提示词。
 * @param input - 只读编译快照输入。
 * @returns 确定性编译结果与诊断。
 */
export function evaluateDeterministicShotCompile(input: {
  readonly shot: CompilerFixtureShot
  readonly allShots: readonly CompilerFixtureShot[]
  readonly assets: readonly CompilerFixtureAsset[]
  readonly locale: 'zh-Hans' | 'en'
  readonly maxDurationSeconds: number
  readonly maxImageSlots: number
  readonly compilerVersion: string
}): DeterministicCompileCheckResult {
  const assetMap = new Map(input.assets.map(item => [item.refKey, item.mediaObjectId]))
  const issues: string[] = []
  const blockedRefs: string[] = []
  const adjustments: string[] = []

  // 检测重复镜号与接续环
  const shotById = new Map<string, CompilerFixtureShot>()
  for (const candidate of input.allShots) {
    if (shotById.has(candidate.shotId)) {
      issues.push(`duplicate_shot:${candidate.shotId}`)
    }
    shotById.set(candidate.shotId, candidate)
  }
  if (input.shot.continuationFromShotId) {
    const visited = new Set<string>([input.shot.shotId])
    let cursor: string | undefined = input.shot.continuationFromShotId
    while (cursor) {
      if (visited.has(cursor)) {
        issues.push(`continuation_cycle:${input.shot.shotId}`)
        break
      }
      visited.add(cursor)
      const prev = shotById.get(cursor)
      if (!prev) {
        issues.push(`missing_predecessor:${cursor}`)
        break
      }
      cursor = prev.continuationFromShotId
    }
  }

  // 按首次出现顺序去重并分配槽位
  const seenRefs: string[] = []
  const imageSlots: { readonly slot: number; readonly refKey: string; readonly mediaObjectId: string }[] = []
  for (const match of input.shot.videoPrompt.matchAll(REF_TOKEN_PATTERN)) {
    const refKey = match[1]
    if (!refKey || seenRefs.includes(refKey)) continue
    seenRefs.push(refKey)
    const mediaObjectId = assetMap.get(refKey)
    if (!mediaObjectId) {
      blockedRefs.push(refKey)
      continue
    }
    if (imageSlots.length >= input.maxImageSlots) {
      issues.push(`slot_overflow:${refKey}`)
      continue
    }
    imageSlots.push({ slot: imageSlots.length + 1, refKey, mediaObjectId })
  }

  // 时长回退记录
  let effectiveDurationSeconds = input.shot.durationSeconds
  if (effectiveDurationSeconds > input.maxDurationSeconds) {
    adjustments.push(`duration:${String(effectiveDurationSeconds)}s->${String(input.maxDurationSeconds)}s`)
    effectiveDurationSeconds = input.maxDurationSeconds
  }

  // 语言渲染（最后才将稳定 @ref 渲染成槽位标签）
  const slotByRef = new Map(imageSlots.map(item => [item.refKey, item.slot]))
  const renderedPrompt = input.shot.videoPrompt.replace(REF_TOKEN_PATTERN, (full, refKey: string) => {
    const slot = slotByRef.get(refKey)
    if (!slot) return full
    return input.locale === 'zh-Hans' ? `图${String(slot)}` : `image${String(slot)}`
  })

  const identityKey = `${input.shot.documentId}:${input.shot.shotId}`
  const fingerprintPayload = JSON.stringify({
    compilerVersion: input.compilerVersion,
    identityKey,
    locale: input.locale,
    effectiveDurationSeconds,
    renderedPrompt,
    imageSlots,
    continuationFromShotId: input.shot.continuationFromShotId ?? null,
  })
  const fingerprint = createHash('sha256').update(fingerprintPayload).digest('hex')

  return {
    identityKey,
    fingerprint,
    renderedPrompt,
    imageSlots,
    effectiveDurationSeconds,
    adjustments,
    blockedRefs,
    issues,
  }
}
