/** 看片链模块：移植自 mina production.watch，按输入顺序执行分段视觉观察与有限修复，产出只读报告。 */
import { z } from 'zod'
import { ChainError, type ChainDiagnostic } from '../../errors.ts'
import { classifyChainFailure } from '../../failure.ts'
import { jsonOutputParser, type ChainOutputIssue, type ChainOutputParseResult } from '../../json-output.ts'
import type { ChainExecutor, ChainModule } from '../../registry.ts'
import { runChainOutput, toChainFailureCompletion, type ChainOutputFailure } from '../../repair.ts'
import type { WatchSegment } from '../../requests.ts'
import type { WatchObservation } from '../../results.ts'
import { validateWatchSegments } from './preflight.ts'
import { NO_MEDIA_MARKER, NO_VIDEO_MARKER, watchProtocols } from './prompt.ts'

/** 默认单次看片同时执行的分段并发数，沿用 mina WATCH_CONCURRENCY。 */
export const WATCH_CONCURRENCY = 3

/** 单段观察正文允许的最大字符数。 */
export const MAX_WATCH_OBSERVATION_CHARS = 20_000

/** 单段匹配、差异、未知项列表各自允许的最大条目数。 */
export const MAX_WATCH_LIST_ITEMS = 200

/** 单条匹配、差异或未知项允许的最大字符数。 */
export const MAX_WATCH_ITEM_CHARS = 2_000

const NO_MEDIA_PATTERN = new RegExp(`\\b(?:${NO_MEDIA_MARKER}|${NO_VIDEO_MARKER})\\b`)

const watchModelOutputSchema = z.strictObject({
  observation: z.string(),
  matches: z.array(z.string()),
  differences: z.array(z.string()),
  unknowns: z.array(z.string()),
})

const parseWatchModelOutput = jsonOutputParser(watchModelOutputSchema)

const LIST_FIELDS = ['matches', 'differences', 'unknowns'] as const

/** `inOrder` 的可选取消信号与早停判定。 */
export interface InOrderOptions {
  readonly signal?: AbortSignal
  readonly shouldStop?: () => boolean
}

/** 看片链执行器的可配置并发与修复上限，由 Host Config 传入校验。 */
export interface WatchChainOptions {
  /** 同时派发的看片分段数上限，默认 `WATCH_CONCURRENCY`。 */
  readonly concurrency?: number
  /** 可选向下收紧的修复次数上限，不得超过报价冻结上限。 */
  readonly maxRepairs?: number
}

/**
 * 以不超过 `limit` 的并发处理全部项，始终按输入顺序返回结果。
 * 移植自 mina `production/watch/chain.ts`，并支持在取消或失败早停时停止派发后续项。
 * @param items - 有序输入项列表。
 * @param limit - 最大并发数，必须为正整数。
 * @param work - 单项异步执行函数。
 * @returns 与输入等长且保持输入顺序的结果数组。
 */
export function inOrder<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]>
/**
 * 以不超过 `limit` 的并发处理输入项，按输入顺序记录结果；收到中止或停止标记后不再派发新项。
 * @param items - 有序输入项列表。
 * @param limit - 最大并发数，必须为正整数。
 * @param work - 单项异步执行函数。
 * @param options - 中止信号与早停判定。
 * @returns 与输入等长的结果数组，未派发项为 `undefined`。
 */
export function inOrder<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
  options: InOrderOptions,
): Promise<(R | undefined)[]>
export async function inOrder<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
  options?: InOrderOptions,
): Promise<(R | undefined)[]> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const results = new Array<R | undefined>(items.length)
  const iterator = items.entries()
  const laneCount = Math.min(limit, items.length)
  const lane = async (): Promise<void> => {
    for (;;) {
      if (options?.signal?.aborted || options?.shouldStop?.()) return
      const next = iterator.next()
      if (next.done) return
      const [index, item] = next.value
      results[index] = await work(item, index)
    }
  }
  await Promise.all(Array.from({ length: laneCount }, lane))
  return results
}

function validateWatchOutput(
  parsed: z.infer<typeof watchModelOutputSchema>,
  segment: WatchSegment,
): ChainOutputParseResult<WatchObservation> {
  const observation = parsed.observation.trim()
  if (NO_MEDIA_PATTERN.test(observation)) {
    return {
      ok: false,
      kind: 'unrepairable',
      errorCode: 'HUA_CHAIN_MEDIA_UNAVAILABLE',
      issues: [{
        code: 'NO_MEDIA_RECEIVED',
        path: 'observation',
        message: '模型未收到可用画面，已停止看片以防止臆测内容。',
      }],
    }
  }
  if (observation.length > MAX_WATCH_OBSERVATION_CHARS) {
    return {
      ok: false,
      kind: 'unrepairable',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      issues: [{
        code: 'WATCH_OBSERVATION_TOO_LARGE',
        path: 'observation',
        message: '单段观察正文超出最大允许长度。',
      }],
    }
  }

  for (const field of LIST_FIELDS) {
    const list = parsed[field]
    if (list.length > MAX_WATCH_LIST_ITEMS) {
      return {
        ok: false,
        kind: 'unrepairable',
        errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
        issues: [{
          code: 'WATCH_LIST_TOO_LARGE',
          path: field,
          message: '单段观察列表条目数超出最大允许上限。',
        }],
      }
    }
    for (const [index, entry] of list.entries()) {
      if (entry.trim().length > MAX_WATCH_ITEM_CHARS) {
        return {
          ok: false,
          kind: 'unrepairable',
          errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
          issues: [{
            code: 'WATCH_ITEM_TOO_LARGE',
            path: `${field}.${index}`,
            message: '单条观察记录超出最大允许长度。',
          }],
        }
      }
    }
  }

  const issues: ChainOutputIssue[] = []
  if (!observation) {
    issues.push({
      code: 'EMPTY_OBSERVATION',
      path: 'observation',
      message: '观察正文为空。',
      repairMessage: 'observation must be a non-empty plain text summary describing directly visible content with source timestamps in seconds.',
    })
  }
  for (const field of LIST_FIELDS) {
    for (const [index, entry] of parsed[field].entries()) {
      if (!entry.trim()) {
        issues.push({
          code: 'EMPTY_WATCH_ITEM',
          path: `${field}.${index}`,
          message: '观察条目不能为空白文本。',
          repairMessage: `${field}[${index}] must be a non-empty plain text string.`,
        })
      }
    }
  }
  const [first, ...rest] = issues
  if (first) {
    return { ok: false, kind: 'format', issues: [first, ...rest] }
  }

  return {
    ok: true,
    value: {
      mediaId: segment.mediaId,
      fromMs: segment.fromMs,
      toMs: segment.toMs,
      observation,
      matches: parsed.matches.map(item => item.trim()),
      differences: parsed.differences.map(item => item.trim()),
      unknowns: parsed.unknowns.map(item => item.trim()),
    },
  }
}

/**
 * 确定性校验单段看片模型的 JSON 输出并绑定冻结区间元数据。
 * 识别 `NO_MEDIA_RECEIVED` / `NO_VIDEO_RECEIVED` 为不可修复的缺画面错误；语法、结构与空白条目进入共享有限修复循环。
 * @param raw - 模型返回的原始可见文本。
 * @param segment - 对应工作项的冻结媒体区间。
 * @returns 带媒体与毫秒区间的 `WatchObservation` 或可定位错误。
 */
export function parseWatchObservation(raw: string, segment: WatchSegment): ChainOutputParseResult<WatchObservation> {
  if (NO_MEDIA_PATTERN.test(raw)) {
    return {
      ok: false,
      kind: 'unrepairable',
      errorCode: 'HUA_CHAIN_MEDIA_UNAVAILABLE',
      issues: [{
        code: 'NO_MEDIA_RECEIVED',
        path: '$',
        message: '模型未收到可用画面，已停止看片以防止臆测内容。',
      }],
    }
  }
  const parsed = parseWatchModelOutput(raw)
  if (!parsed.ok) return parsed
  return validateWatchOutput(parsed.value, segment)
}

function validateWatchChainOptions(options: WatchChainOptions): { readonly concurrency: number; readonly maxRepairs?: number } {
  const concurrency = options.concurrency ?? WATCH_CONCURRENCY
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  }
  if (options.maxRepairs !== undefined && (!Number.isSafeInteger(options.maxRepairs) || options.maxRepairs < 0)) {
    throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  }
  return { concurrency, ...(options.maxRepairs !== undefined && { maxRepairs: options.maxRepairs }) }
}

/**
 * 按指定并发与修复上限构造 `watch` 链执行器。
 * 各分段受限并发执行并通过 `runChainOutput` 校验与修复，始终按输入区间顺序返回只读观察报告；
 * 任一段不可恢复失败或收到取消信号后不再派发新段，并等待在途分段收尾后结算累计用量。
 * @param options - 由 Host Config 校验注入的并发数与可选修复上限。
 * @returns 可注册到 `ChainRegistry` 的看片链执行器。
 */
export function createWatchExecutor(options: WatchChainOptions = {}): ChainExecutor {
  const { concurrency, maxRepairs } = validateWatchChainOptions(options)

  return async (input, execution) => {
    if (input.chain !== 'watch') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    const { segments } = input.intent
    validateWatchSegments(segments)
    const { model, signal } = execution
    if (!model) throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE')
    if (maxRepairs !== undefined && maxRepairs > model.limits.maxRepairs) {
      throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    }

    const segmentController = new AbortController()
    const onAbort = (): void => { segmentController.abort(signal.reason) }
    if (signal.aborted) {
      segmentController.abort(signal.reason)
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    let completed = 0
    let firstFailure: ChainOutputFailure | undefined
    const segmentDiagnostics = new Array<readonly ChainDiagnostic[] | undefined>(segments.length)

    try {
      const results = await inOrder(
        segments,
        concurrency,
        async (segment, index): Promise<WatchObservation | undefined> => {
          try {
            const output = await runChainOutput({
              unit: index,
              model,
              signal: segmentController.signal,
              locale: input.locale,
              ...(maxRepairs !== undefined && { maxRepairs }),
              parse: raw => parseWatchObservation(raw, segment),
            })
            if (!output.ok) {
              if (!firstFailure) {
                firstFailure = output
                segmentController.abort()
              }
              return undefined
            }
            segmentDiagnostics[index] = output.diagnostics
            completed += 1
            execution.progress(completed, model.usage)
            return output.value
          } catch (error) {
            if (!firstFailure) {
              const classified = classifyChainFailure(error, signal)
              firstFailure = classified.status === 'cancelled'
                ? { ok: false, status: 'cancelled', category: 'cancelled', attempts: [], repairs: 0, diagnostics: [] }
                : {
                    ok: false,
                    status: classified.status,
                    category: classified.category,
                    errorCode: classified.errorCode,
                    attempts: [],
                    repairs: 0,
                    diagnostics: classified.diagnostics,
                  }
              segmentController.abort()
            }
            return undefined
          }
        },
        { signal, shouldStop: () => firstFailure !== undefined },
      )

      if (signal.aborted) {
        return { status: 'cancelled', usage: model.usage, diagnostics: [] }
      }
      if (firstFailure) {
        return toChainFailureCompletion(firstFailure, model.usage)
      }

      const ordered: WatchObservation[] = []
      const diagnostics: ChainDiagnostic[] = []
      for (let index = 0; index < segments.length; index++) {
        const observation = results[index]
        if (!observation) {
          return {
            status: 'failed',
            errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
            usage: model.usage,
            diagnostics: [{ code: 'INCOMPLETE_WATCH_OBSERVATIONS', message: '看片分段观察结果不完整。' }],
          }
        }
        ordered.push(observation)
        const itemDiagnostics = segmentDiagnostics[index]
        if (itemDiagnostics?.length) diagnostics.push(...itemDiagnostics)
      }

      return {
        status: 'succeeded',
        candidate: { chain: 'watch', observations: ordered },
        diagnostics,
        usage: model.usage,
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

/** 使用默认并发度的 `watch` 链执行器。 */
export const executeWatchChain: ChainExecutor = createWatchExecutor()

/**
 * 构造可注册到 `ChainRegistry` 的 `watch` 链模块。
 * @param options - 可选分段并发与修复上限配置。
 * @returns 带双语内置协议与执行器的 `ChainModule`。
 */
export function createWatchChain(options: WatchChainOptions = {}): ChainModule {
  return {
    key: 'watch',
    protocols: watchProtocols,
    execute: createWatchExecutor(options),
  }
}

/** 使用默认配置、可直接注册到 `ChainRegistry` 的 `watch` 链模块。 */
export const watchChain: ChainModule = createWatchChain()
