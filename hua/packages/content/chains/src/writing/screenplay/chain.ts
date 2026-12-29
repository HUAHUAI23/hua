/** 剧本创作链模块，基于冻结输入流式生成纯 Markdown 剧本候选，并通过共享修复循环校验输出。 */
import { extractReferences } from '@hua/contracts'
import type { BasisRef } from '@hua/documents'
import { ChainError } from '../../errors.ts'
import type { ChainOutputParseResult } from '../../json-output.ts'
import type { ChainExecutor, ChainModule } from '../../registry.ts'
import { runChainOutput, toChainFailureCompletion } from '../../repair.ts'
import type { ChainIntents, DocumentSource, WrittenOpening } from '../../requests.ts'
import { screenplayProtocols } from './prompt.ts'

/** 单份剧本候选的最大字符数，沿用 mina 文档正文保护上限。 */
export const MAX_SCREENPLAY_CHARS = 500_000

const EDGE_NOISE = /^[\s\u200B\u200C\u200D\u2060\uFEFF]+|[\s\u200B\u200C\u200D\u2060\uFEFF]+$/g
const SINGLE_MARKDOWN_FENCE = /^```(?:markdown|md|text|txt)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i
const LEADING_FENCE = /^\s*```(?:markdown|md|text|txt)?[ \t]*\r?\n/i
const WRAPPER_TAG = /<\/?(?:mina|hua)-(?:outline|script|batch-summary)\b/i
const MAX_REPORTED_REFS = 10

function isJsonWrapper(text: string): boolean {
  if (!(text.startsWith('{') && text.endsWith('}')) && !(text.startsWith('[') && text.endsWith(']'))) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null
  } catch (error) {
    // 解析失败说明文本是普通正文而非 JSON 包装。
    void error
    return false
  }
}

/**
 * 按与输入冻结及应用复核一致的顺序提取本次剧本请求实际读取的上游文档依据。
 * @param intent - 剧本链请求意图。
 * @returns 不含读取区间的有序 `BasisRef` 列表（顺序为原文、上一稿、承接稿）。
 */
export function screenplayBasisRefs(intent: ChainIntents['screenplay']): readonly BasisRef[] {
  const sources: readonly (DocumentSource | undefined)[] = [
    intent.source,
    intent.draft,
    ...(intent.continuity ?? []),
  ]
  return sources
    .filter((source): source is DocumentSource => source !== undefined)
    .map(({ documentId, version }) => ({ documentId, version }))
}

/**
 * 确定性校验剧本链的纯 Markdown 文本输出。
 * 仅剥离首尾不可见空白及单个外层 Markdown 代码围栏；拒绝空文本、结构化包装、未闭合围栏、超长正文和正文中的 `@ref` 标记。
 * @param raw - 模型返回的原始可见文本。
 * @returns 归一化后的剧本文本或可定位的格式/语义/不可修复错误。
 */
export function parseScreenplayOutput(raw: string): ChainOutputParseResult<string> {
  let text = raw.replace(EDGE_NOISE, '')
  if (!text) {
    return {
      ok: false,
      kind: 'format',
      issues: [{
        code: 'EMPTY_SCREENPLAY',
        path: '$',
        message: '剧本正文为空。',
        repairMessage: 'The screenplay output is empty. Return the complete plain markdown screenplay text.',
      }],
    }
  }

  if (text.startsWith('```')) {
    const body = SINGLE_MARKDOWN_FENCE.exec(text)?.[1]
    if (body !== undefined && !body.includes('```')) {
      text = body.replace(EDGE_NOISE, '')
      if (!text) {
        return {
          ok: false,
          kind: 'format',
          issues: [{
            code: 'EMPTY_SCREENPLAY',
            path: '$',
            message: '剧本正文为空。',
            repairMessage: 'The screenplay inside the code fence is empty. Return the complete plain markdown screenplay text without code fences.',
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
          message: '剧本正文包含非协议允许或未闭合的代码块围栏。',
          repairMessage: 'Return plain markdown screenplay text without code fences or surrounding commentary.',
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
        message: '输出包含结构化包装而非纯 Markdown 剧本正文。',
        repairMessage: 'Return plain markdown screenplay text directly without JSON or XML wrapper tags.',
      }],
    }
  }

  if (text.length > MAX_SCREENPLAY_CHARS) {
    return {
      ok: false,
      kind: 'unrepairable',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      issues: [{
        code: 'SCREENPLAY_TOO_LARGE',
        path: '$',
        message: '剧本正文超出最大允许长度。',
      }],
    }
  }

  const references = extractReferences(text)
  if (references.length > 0) {
    const tokens = [...new Set(references.map(ref => ref.written ?? ref.token))]
    const preview = tokens.slice(0, MAX_REPORTED_REFS).join(', ')
    const extra = tokens.length > MAX_REPORTED_REFS ? ` (+${tokens.length - MAX_REPORTED_REFS} more)` : ''
    return {
      ok: false,
      kind: 'semantic',
      issues: [{
        code: 'FORBIDDEN_REF_TOKEN',
        path: '$',
        message: '剧本正文不允许包含 @ref 引用标记，请使用自然名称。',
        repairMessage: `Screenplay prose must not contain @ref tokens (${preview}${extra}). Replace every @ref token with the natural character, scene, or prop name.`,
      }],
    }
  }

  return { ok: true, value: text }
}

/** 外层 Markdown 围栏属于输出协议，停止时可能还没收到结束行。 */
function screenplayBody(raw: string): string {
  if (!LEADING_FENCE.test(raw)) return raw
  return raw.replace(LEADING_FENCE, '').replace(/\r?\n```\s*$/, '')
}

/**
 * @param text - 停下时的可见原文。
 * @returns 包含末行的全部正文。原文本身过不了检查时不可续写。
 */
export function splitWrittenText(text: string): Pick<WrittenOpening, 'text'> | undefined {
  const body = screenplayBody(text)
  return parseScreenplayOutput(body).ok ? { text: body } : undefined
}

/**
 * @param opening - 续写前保留的全部正文，从头写时为空串。
 * @param reply - 本次尝试到目前为止的模型输出。
 * @returns 实时稿和候选共用的正文。只去掉完整重复的开头。
 */
export function joinWrittenText(opening: string, reply: string): string {
  const body = screenplayBody(reply)
  return body.startsWith(opening) ? body : opening + body
}

/**
 * 执行一次 `screenplay` 链：通过 `runChainOutput` 流式生成并校验剧本正文，按请求来源组装 `basisRefs`。
 * @param input - 已冻结并审批的链请求，必须是 `screenplay` 链。
 * @param execution - Host 注入的模型流、取消信号、协议与进度回调。
 * @returns 带剧本文本与 `basisRefs` 的成功候选，或归类后的失败/取消终态。
 */
export const executeScreenplayChain: ChainExecutor = async (input, execution) => {
  if (input.chain !== 'screenplay') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const { model, signal } = execution
  if (!model) throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE')
  const written = input.intent.step?.written

  const output = await runChainOutput({
    unit: 0,
    model,
    signal,
    locale: input.locale,
    parse: raw => {
      const parsed = parseScreenplayOutput(raw)
      return parsed.ok && written ? parseScreenplayOutput(joinWrittenText(written.text, raw)) : parsed
    },
  })
  if (!output.ok) return toChainFailureCompletion(output, model.usage)

  return {
    status: 'succeeded',
    candidate: {
      chain: 'screenplay',
      content: output.value,
      basisRefs: screenplayBasisRefs(input.intent),
    },
    diagnostics: output.diagnostics,
    usage: model.usage,
  }
}

/** 可直接注册到 `ChainRegistry` 的 `screenplay` 链模块。 */
export const screenplayChain: ChainModule = {
  key: 'screenplay',
  protocols: screenplayProtocols,
  execute: executeScreenplayChain,
}
