/** 分镜创作链模块，基于冻结剧本、资产清单与可选草稿/风格生成固定格式分镜候选并经共享修复循环校验。 */
import { promptNames } from '../../asset-names.ts'
import { extractReferences } from '@hua/contracts'
import type { BasisRef } from '@hua/documents'
import { ChainError } from '../../errors.ts'
import type { ChainOutputIssue, ChainOutputParseResult } from '../../json-output.ts'
import type { ChainExecutor, ChainModule } from '../../registry.ts'
import { runChainOutput, toChainFailureCompletion } from '../../repair.ts'
import type { ChainIntents, DocumentSource } from '../../requests.ts'
import type { StoryboardShot } from '../../results.ts'
import { storyboardProtocols } from './prompt.ts'
import {
  formatStoryboardDocument,
  normalizeStoryboardText,
  parseStoryboardDocument,
  stripInvisibleMarks,
  type StoryboardDocumentShot,
  type StoryboardParseError,
} from './protocol.ts'

/** 单份分镜候选的最大字符数，沿用文档正文保护上限。 */
export const MAX_STORYBOARD_CHARS = 500_000

const EDGE_NOISE = /^[\s\u200B\u200C\u200D\u2060\uFEFF]+|[\s\u200B\u200C\u200D\u2060\uFEFF]+$/g
const SINGLE_TEXT_FENCE = /^```(?:text|txt|markdown|md|storyboard)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i
const WRAPPER_TAG = /<\/?(?:mina|hua)-(?:outline|script|storyboard|batch-summary)\b/i
const ASSET_REF_KINDS = new Set(['character', 'scene', 'prop', 'variant', 'image'])
const MAX_REPORTED_REFS = 10

/** 分镜链严格校验通过后的规范化文本与镜头列表。 */
export interface StoryboardOutputValue {
  readonly content: string
  readonly shots: readonly StoryboardShot[]
  readonly parsedShots: readonly StoryboardDocumentShot[]
}

/** 分镜输出校验的可选上下文约束。 */
export interface ParseStoryboardOutputOptions {
  /** 冻结资产清单内允许引用的键集合；传入时拒绝编造的资产 @ref。 */
  readonly knownRefs?: ReadonlySet<string>
  /** 可选单镜时长上限（秒），超出时按可纠正语义错误进入修复。 */
  readonly maxDurationSeconds?: number
}

function isJsonWrapper(text: string): boolean {
  if (!(text.startsWith('{') && text.endsWith('}')) && !(text.startsWith('[') && text.endsWith(']'))) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null
  } catch (error) {
    // 非合法 JSON 说明文本属于普通正文而非 JSON 包装。
    void error
    return false
  }
}

/**
 * 按与输入冻结及应用复核一致的顺序提取本次分镜请求实际读取的上游文档依据。
 * @param intent - 分镜链请求意图。
 * @returns 不含读取区间的有序 `BasisRef` 列表（顺序为剧本、可选分镜草稿）。
 */
export function storyboardBasisRefs(intent: ChainIntents['storyboard']): readonly BasisRef[] {
  const sources: readonly (DocumentSource | undefined)[] = [intent.script, intent.draft]
  return sources
    .filter((source): source is DocumentSource => source !== undefined)
    .map(({ documentId, version }) => ({ documentId, version }))
}

function mapParseErrorToIssue(error: StoryboardParseError): { readonly kind: 'format' | 'semantic'; readonly issue: ChainOutputIssue } {
  const shotPath = error.shotIndex !== undefined ? `shots.${error.shotIndex}` : '$'
  switch (error.code) {
    case 'duplicate_shot_number':
      return {
        kind: 'semantic',
        issue: {
          code: 'DUPLICATE_SHOT_NUMBER',
          path: `${shotPath}.index`,
          message: '分镜中存在重复的镜头序号。',
          ...(error.shotId && { shotId: error.shotId }),
          repairMessage: `Duplicate shot ordinal #shot ${error.value ?? '?'} at line ${error.line}. Give every shot a unique increasing integer ordinal.`,
        },
      }
    case 'duplicate_shot_id':
      return {
        kind: 'semantic',
        issue: {
          code: 'DUPLICATE_SHOT_ID',
          path: `${shotPath}.shotId`,
          message: '分镜中存在重复的稳定镜号。',
          ...(error.shotId && { shotId: error.shotId }),
          repairMessage: `Duplicate stable shot id [${error.value ?? '?'}] at line ${error.line}. Keep the original shot's id and assign a fresh unique [sh_xxxx] id to the duplicate shot.`,
        },
      }
    case 'invalid_predecessor':
      return {
        kind: 'format',
        issue: {
          code: 'INVALID_CONTINUATION',
          path: `${shotPath}.continues`,
          message: '镜头接续字段缺少合法的目标镜号。',
          ...(error.shotId && { shotId: error.shotId }),
          repairMessage: `Invalid continues header at line ${error.line}. Write "continues: sh_xxxx | <basis>" referencing an earlier shot id, or remove the continues header.`,
        },
      }
    case 'missing_predecessor':
      return {
        kind: 'semantic',
        issue: {
          code: 'MISSING_PREDECESSOR',
          path: `${shotPath}.continues`,
          message: '镜头接续引用了不存在的前驱镜号。',
          ...(error.shotId && { shotId: error.shotId }),
          repairMessage: `Continuation target "${error.value ?? '?'}" at line ${error.line} does not exist in this storyboard. Reference an earlier shot's [sh_xxxx] or remove continues.`,
        },
      }
    case 'forward_predecessor':
      return {
        kind: 'semantic',
        issue: {
          code: 'FORWARD_PREDECESSOR',
          path: `${shotPath}.continues`,
          message: '镜头接续不能指向排在后面的镜头。',
          ...(error.shotId && { shotId: error.shotId }),
          repairMessage: `Continuation target "${error.value ?? '?'}" at line ${error.line} appears later in the storyboard. Only an earlier shot may be continued.`,
        },
      }
    case 'predecessor_cycle':
      return {
        kind: 'semantic',
        issue: {
          code: 'PREDECESSOR_CYCLE',
          path: `${shotPath}.continues`,
          message: '镜头接续存在自环或循环依赖。',
          ...(error.shotId && { shotId: error.shotId }),
          repairMessage: `Continuation at line ${error.line} forms a self-loop or cycle. Remove the cyclic continues link or point only to a strictly earlier shot.`,
        },
      }
    case 'invalid_duration':
      return {
        kind: 'format',
        issue: {
          code: 'INVALID_DURATION',
          path: `${shotPath}.duration`,
          message: '镜头时长格式无效，必须为正整数秒。',
          ...(error.shotId && { shotId: error.shotId }),
          repairMessage: `Invalid duration at line ${error.line}. Write a positive whole number of seconds like "duration: 6s".`,
        },
      }
    default:
      return {
        kind: 'format',
        issue: {
          code: 'INVALID_SHOT_HEADER',
          path: shotPath,
          message: '镜头头格式不符合分镜协议。',
          ...(error.shotId && { shotId: error.shotId }),
          repairMessage: `Malformed shot header at line ${error.line}: ${error.message}`,
        },
      }
  }
}

/**
 * 确定性校验分镜链的固定协议输出，拒绝重复镜号、缺失或非法时长、无效/前向/成环接续、空正文及未知资产引用。
 * 通过后返回规范化文本（保留镜号、时长、接续、来源、提示词与可选首帧）及结构化镜头列表。
 * @param raw - 模型返回的原始可见文本。
 * @param options - 可选的冻结资产键集合与单镜时长上限。
 * @returns 规范化分镜结果或可定位的格式/语义/不可修复错误。
 */
export function parseStoryboardOutput(
  raw: string,
  options: ParseStoryboardOutputOptions = {},
): ChainOutputParseResult<StoryboardOutputValue> {
  let text = stripInvisibleMarks(raw).replace(EDGE_NOISE, '')
  if (!text) {
    return {
      ok: false,
      kind: 'format',
      issues: [{
        code: 'EMPTY_STORYBOARD',
        path: '$',
        message: '分镜输出为空。',
        repairMessage: 'The storyboard output is empty. Return the complete storyboard using #shot <n> [sh_xxxx] blocks.',
      }],
    }
  }

  if (text.startsWith('```')) {
    const unwrapped = SINGLE_TEXT_FENCE.exec(text)?.[1]
    if (unwrapped !== undefined && !unwrapped.includes('```')) {
      text = unwrapped.replace(EDGE_NOISE, '')
      if (!text) {
        return {
          ok: false,
          kind: 'format',
          issues: [{
            code: 'EMPTY_STORYBOARD',
            path: '$',
            message: '分镜输出为空。',
            repairMessage: 'The storyboard inside the code fence is empty. Return the complete storyboard without code fences.',
          }],
        }
      }
    } else {
      return {
        ok: false,
        kind: 'format',
        issues: [{
          code: 'UNEXPECTED_CODE_FENCE',
          path: '$',
          message: '分镜输出包含非协议允许或未闭合的代码块围栏。',
          repairMessage: 'Return the storyboard protocol directly without code fences or surrounding commentary.',
        }],
      }
    }
  }

  if (WRAPPER_TAG.test(text) || isJsonWrapper(text)) {
    return {
      ok: false,
      kind: 'format',
      issues: [{
        code: 'UNEXPECTED_WRAPPER',
        path: '$',
        message: '输出包含结构化包装而非固定分镜协议正文。',
        repairMessage: 'Return the plain storyboard protocol (#shot <n> [sh_xxxx], duration, ---, body) without JSON or XML wrapper tags.',
      }],
    }
  }

  if (text.length > MAX_STORYBOARD_CHARS) {
    return {
      ok: false,
      kind: 'unrepairable',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      issues: [{
        code: 'STORYBOARD_TOO_LARGE',
        path: '$',
        message: '分镜正文超出最大允许长度。',
      }],
    }
  }

  const normalized = normalizeStoryboardText(text)
  const parsed = parseStoryboardDocument(normalized)
  const issues: ChainOutputIssue[] = []
  let hasFormatError = false

  const duplicateIdIndices = new Set<number>()
  const invalidDurationIndices = new Set<number>()
  for (const error of parsed.errors) {
    if (error.code === 'duplicate_shot_id' && error.shotIndex !== undefined) duplicateIdIndices.add(error.shotIndex)
    if (error.code === 'invalid_duration' && error.shotIndex !== undefined) invalidDurationIndices.add(error.shotIndex)
    const mapped = mapParseErrorToIssue(error)
    if (mapped.kind === 'format') hasFormatError = true
    issues.push(mapped.issue)
  }

  for (const [index, shot] of parsed.shots.entries()) {
    const shotPath = `shots.${index}`
    if (!shot.shotId && !duplicateIdIndices.has(index)) {
      hasFormatError = true
      issues.push({
        code: 'MISSING_SHOT_ID',
        path: `${shotPath}.shotId`,
        message: '每个镜头必须携带唯一的 [sh_xxxx] 稳定镜号。',
        repairMessage: `Shot #${shot.index} is missing a stable [sh_xxxx] id in its "#shot ${shot.index} [sh_xxxx]" header.`,
      })
    }

    if (!shot.duration && !invalidDurationIndices.has(index)) {
      hasFormatError = true
      issues.push({
        code: 'MISSING_DURATION',
        path: `${shotPath}.duration`,
        message: '每个镜头必须标明正整数秒时长。',
        ...(shot.shotId && { shotId: shot.shotId }),
        repairMessage: `Shot #${shot.index}${shot.shotId ? ` [${shot.shotId}]` : ''} is missing a "duration: <n>s" header.`,
      })
    } else if (shot.duration?.kind === 'default') {
      hasFormatError = true
      issues.push({
        code: 'DEFAULT_DURATION_NOT_ALLOWED',
        path: `${shotPath}.duration`,
        message: '分镜时长必须写成明确的正整数秒，不能使用 default。',
        ...(shot.shotId && { shotId: shot.shotId }),
        repairMessage: `Shot #${shot.index}${shot.shotId ? ` [${shot.shotId}]` : ''} uses "duration: default". Replace it with explicit positive whole seconds like "duration: 6s".`,
      })
    } else if (
      shot.duration?.kind === 'seconds'
      && options.maxDurationSeconds !== undefined
      && shot.duration.seconds > options.maxDurationSeconds
    ) {
      issues.push({
        code: 'DURATION_EXCEEDS_LIMIT',
        path: `${shotPath}.duration`,
        message: '镜头时长超出允许上限。',
        ...(shot.shotId && { shotId: shot.shotId }),
        repairMessage: `Shot #${shot.index}${shot.shotId ? ` [${shot.shotId}]` : ''} lasts ${shot.duration.seconds}s, exceeding the ${options.maxDurationSeconds}s limit. Split or shorten this shot.`,
      })
    }

    if (!shot.body.trim()) {
      hasFormatError = true
      issues.push({
        code: 'EMPTY_SHOT_BODY',
        path: `${shotPath}.body`,
        message: '镜头正文提示词不能为空。',
        ...(shot.shotId && { shotId: shot.shotId }),
        repairMessage: `Shot #${shot.index}${shot.shotId ? ` [${shot.shotId}]` : ''} has an empty body after "---". Write the shot prompt prose.`,
      })
    }

    const knownRefs = options.knownRefs
    if (knownRefs) {
      const checkRefs = (sectionText: string, field: 'body' | 'firstFrame') => {
        const unknown = [...new Set(extractReferences(sectionText)
          .filter(ref => ASSET_REF_KINDS.has(ref.kind) && !knownRefs.has(ref.refKey))
          .map(ref => ref.token))]
        if (unknown.length === 0) return
        const preview = unknown.slice(0, MAX_REPORTED_REFS).join(', ')
        const extra = unknown.length > MAX_REPORTED_REFS ? ` (+${unknown.length - MAX_REPORTED_REFS} more)` : ''
        issues.push({
          code: 'UNKNOWN_ASSET_REF',
          path: `${shotPath}.${field}`,
          message: '镜头正文引用了资产清单中不存在的 @ref 键。',
          ...(shot.shotId && { shotId: shot.shotId }),
          repairMessage: `Shot #${shot.index}${shot.shotId ? ` [${shot.shotId}]` : ''} references unknown asset key(s): ${preview}${extra}. Use only @refs listed in the asset manifest or describe them in plain prose.`,
        })
      }
      checkRefs(shot.body, 'body')
      if (shot.firstFrame) checkRefs(shot.firstFrame, 'firstFrame')
    }
  }

  const [first, ...rest] = issues
  if (first) {
    return {
      ok: false,
      kind: hasFormatError ? 'format' : 'semantic',
      issues: [first, ...rest],
    }
  }

  const canonical = formatStoryboardDocument(parsed.shots)
  const roundTripped = parseStoryboardDocument(canonical)
  if (!roundTripped.ok || roundTripped.shots.length !== parsed.shots.length) {
    return {
      ok: false,
      kind: 'format',
      issues: [{
        code: 'ROUNDTRIP_MISMATCH',
        path: '$',
        message: '规范化后的分镜文本未能通过往返校验。',
        repairMessage: 'The storyboard failed canonical round-trip validation. Ensure every #shot header, setting line, and "---" separator is clean.',
      }],
    }
  }

  const shots: StoryboardShot[] = []
  for (const shot of roundTripped.shots) {
    if (!shot.shotId || shot.duration?.kind !== 'seconds') {
      return {
        ok: false,
        kind: 'format',
        issues: [{
          code: 'ROUNDTRIP_MISMATCH',
          path: '$',
          message: '规范化后的分镜文本未能通过往返校验。',
          repairMessage: 'The storyboard failed canonical round-trip validation. Ensure every #shot header carries [sh_xxxx] and positive seconds.',
        }],
      }
    }
    shots.push({
      shotId: shot.shotId,
      body: shot.body,
      durationSeconds: shot.duration.seconds,
      ...(shot.continues && { predecessor: shot.continues.shotId }),
    })
  }

  return {
    ok: true,
    value: {
      content: canonical,
      shots,
      parsedShots: roundTripped.shots,
    },
  }
}

/**
 * 执行一次 `storyboard` 链：读取冻结资产清单，通过 `runChainOutput` 流式生成并校验固定格式分镜，按请求来源组装 `basisRefs`。
 * @param input - 已冻结并审批的链请求，必须是 `storyboard` 链。
 * @param execution - Host 注入的模型流、取消信号、协议与进度回调。
 * @returns 带规范化分镜正文、结构化镜头列表与 `basisRefs` 的成功候选，或归类后的失败/取消终态。
 */
export const executeStoryboardChain: ChainExecutor = async (input, execution) => {
  if (input.chain !== 'storyboard') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const { model, signal } = execution
  if (!model) throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE')

  const context = model.context(0)
  const names = promptNames(context.assets)
  const knownRefs = context.assets ? new Set(Object.keys(context.assets.refs)) : undefined

  const output = await runChainOutput({
    unit: 0,
    model,
    signal,
    locale: input.locale,
    parse: raw => names.parse(raw, text => parseStoryboardOutput(text, { ...(knownRefs && { knownRefs }) })),
  })
  if (!output.ok) return toChainFailureCompletion(output, model.usage)

  return {
    status: 'succeeded',
    candidate: {
      chain: 'storyboard',
      content: output.value.content,
      basisRefs: storyboardBasisRefs(input.intent),
      shots: output.value.shots,
    },
    diagnostics: output.diagnostics,
    usage: model.usage,
  }
}

/** 可直接注册到 `ChainRegistry` 的 `storyboard` 链模块。 */
export const storyboardChain: ChainModule = {
  key: 'storyboard',
  protocols: storyboardProtocols,
  execute: executeStoryboardChain,
}
