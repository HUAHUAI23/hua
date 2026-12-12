import { z } from 'zod'

import type { StoryAssetSummary } from '@mina/contracts/modules/story-assets'
import type { MinaLocale } from '@mina/i18n'

import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import type { ChainRuntimeDeps } from '../chain-module'
import { jsonProtocolParser } from '../runtime/json-protocol'
import { runProtocolCompletion } from '../runtime/protocol-completion'
import { buildAssetIndex } from './asset-manifest'

/**
 * Recovers assets literal matching cannot reach.
 *
 * Deterministic selection matches ref keys and names, so it covers a
 * storyboard whose vocabulary shares a source with the asset library —
 * which is what the Mina pipeline produces, because extraction keeps
 * the source text's spelling. It cannot cover an alias used throughout
 * ("小月" for an asset named "林照月"), a synonym ("箭矢" for "断箭"),
 * or a location the prose never names. Those need judgment, so this
 * runs one model call over the whole run and unions its answer into
 * the deterministic pool. It never replaces that pool: a literal match
 * is evidence, and evidence outranks judgment.
 */
export const SEMANTIC_RECALL_STEP_ID = 'assets.recall'

/** Bounded so one pass cannot flood a small per-shot budget. */
const MAX_SEMANTIC_REF_KEYS = 60

const SemanticRecallSchema = z.object({
  refKeys: z.array(z.string().trim().min(1).max(160)).max(MAX_SEMANTIC_REF_KEYS).default([]),
})

const parseSemanticRecall = jsonProtocolParser(SemanticRecallSchema)

const systemPrompt = (locale: MinaLocale): string =>
  locale === 'zh-Hans'
    ? `你是 Mina 的资产召回器。

给你一份项目资产索引和一整份分镜文本。判断这份分镜会用到索引里的哪些资产，返回它们的 ref key。

判断依据：
- 别名和简称：分镜写「小月」而索引里是「林照月」，这是同一个人。
- 同义词：分镜写「箭矢」而索引里是「断箭」。
- 未提名的空间：分镜只写「帐中」「案几后」，但整场戏发生在索引里的某个场景内。
- 代词指代的对象：分镜写「她」，从上下文能判断是谁。

规则：
- 只返回索引里真实存在的 ref key，一个都不要编造。
- 只返回这份分镜确实会用到的；宁可少返回，也不要把整个索引倒回来。
- 名字字面相同的资产不用返回，它们已经被字面匹配覆盖了；你的价值在字面匹配不到的那些。
- 只返回 JSON，不要解释。`
    : `You are Mina's asset recall pass.

You are given a project asset index and a whole storyboard. Decide which assets in the index this storyboard actually uses, and return their ref keys.

What to look for:
- Aliases and short forms: the storyboard says "Xiao Yue" where the index says "Lin Zhaoyue" — the same person.
- Synonyms: the storyboard says "arrow shaft" where the index says "broken arrow".
- Unnamed locations: the storyboard only says "behind the desk" or "in the tent", but the scene it plays in is in the index.
- Pronoun referents: the storyboard says "she", and the surrounding text makes the referent clear.

Rules:
- Return only ref keys that exist in the index. Never invent one.
- Return only what this storyboard actually uses; under-return rather than echoing the index back.
- Do not bother returning assets whose names appear verbatim in the storyboard — literal matching already covers those. Your value is the ones it cannot reach.
- Return JSON only, with no commentary.`

const outputProtocol = (locale: MinaLocale): string =>
  locale === 'zh-Hans'
    ? `## 输出协议
只返回如下结构的 JSON：

\`\`\`json
{ "refKeys": ["char_linzhaoyue", "scene_bingfang"] }
\`\`\``
    : `## Output protocol
Return only JSON in this shape:

\`\`\`json
{ "refKeys": ["char_linzhaoyue", "scene_bingfang"] }
\`\`\``

export interface SemanticAssetRecallInput {
  assets: StoryAssetSummary[]
  input: GenerateAssistantMessageInput
  locale: MinaLocale
  /** The whole run's text, such as an entire storyboard. */
  runText: string
}

type RecallDeps = Pick<ChainRuntimeDeps, 'llmTrace' | 'modelFactory' | 'timeoutMs'>

/**
 * True whenever the library exceeds the budget, so that not every asset can be offered to every
 * shot. Literal matching filling the run-level budget says nothing about the individual shot
 * that describes a place or a person in other words; recall is what lets that shot find it.
 */
export const shouldRunSemanticRecall = (input: {
  assetCount: number
  deterministicPoolSize: number
  limit: number
}): boolean => input.assetCount > input.limit

/**
 * Cache keyed by the exact inputs that determine the answer. A rerun of
 * the same storyboard against the same library reuses the same ref
 * keys, so cross-shot identity does not shift between runs. The cache
 * is process-local: it stabilizes reruns within a process and is a
 * cost saving elsewhere, not a correctness guarantee.
 */
const MAX_CACHE_ENTRIES = 200
const cache = new Map<string, string[]>()

const cacheKey = (input: SemanticAssetRecallInput): string =>
  [
    input.input.accountId,
    input.locale,
    Bun.hash(input.assets.map((asset) => asset.refKey).join('\n')).toString(16),
    Bun.hash(input.runText).toString(16),
  ].join(':')

const remember = (key: string, refKeys: string[]): string[] => {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next()
    if (!oldest.done) {
      cache.delete(oldest.value)
    }
  }
  cache.set(key, refKeys)
  return refKeys
}

/** Exposed for tests; the cache is otherwise invisible to callers. */
export const clearSemanticAssetRecallCache = (): void => cache.clear()

/**
 * One model call for the whole run. Failure is not fatal: recall is an
 * improvement over arbitrary filler, so a failed pass returns nothing
 * and selection falls back to the deterministic ladder.
 */
export const recallAssetsSemantically = async (
  deps: RecallDeps,
  input: SemanticAssetRecallInput,
): Promise<string[]> => {
  const key = cacheKey(input)
  const cached = cache.get(key)
  if (cached) {
    return cached
  }

  const known = new Set(input.assets.map((asset) => asset.refKey))
  const index = buildAssetIndex(input.assets, input.locale).text
  const completion = await runProtocolCompletion(deps, {
    data: { chainKey: 'production.storyboard_to_video' },
    input: input.input,
    stepId: SEMANTIC_RECALL_STEP_ID,
  }, {
    buildRepairPrompt: (raw, errors) => [
      index,
      `Storyboard:\n${input.runText}`,
      `Invalid output:\n${raw}`,
      `Parser errors:\n${errors.map((error) => `- ${error}`).join('\n')}`,
      'Rewrite the invalid output so it is exactly the JSON object required by the output protocol. No commentary.',
    ].join('\n\n'),
    content: [index, `Storyboard:\n${input.runText}`].join('\n\n'),
    parse: parseSemanticRecall,
    system: [systemPrompt(input.locale), outputProtocol(input.locale)].join('\n\n'),
  })

  // Invented keys are dropped rather than reported: recall is advisory,
  // and the deterministic ladder is unaffected by what it returns.
  return remember(key, (completion.value?.refKeys ?? []).filter((refKey) => known.has(refKey)))
}
