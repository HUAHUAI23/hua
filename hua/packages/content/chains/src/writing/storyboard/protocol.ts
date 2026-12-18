/** 分镜固定读写协议、归一化、结构校验与手改稿往返编辑纯函数。 */
import { ShotIdSchema, type ShotId } from '@hua/contracts'
import type { PromptLocale } from '@hua/prompt-packs'

/** 分镜稳定镜号格式（sh_ 后 4-8 位小写字母或数字）。 */
export const STORYBOARD_SHOT_ID_PATTERN = /^sh_[a-z0-9]{4,8}$/

/** 单镜时长设置。 */
export type StoryboardDuration =
  | { readonly kind: 'default' }
  | { readonly kind: 'seconds'; readonly seconds: number }

/** 单镜接续声明，指向上一镜头的稳定镜号并保留接续依据。 */
export interface StoryboardContinuation {
  readonly shotId: ShotId
  readonly basis?: string
}

/** 无法建立接续关系时保留的原始写法与原因，避免丢弃作者手改内容。 */
export interface StoryboardUnreadContinuation {
  readonly written: string
  readonly reason: 'no_shot_id' | 'itself' | 'missing' | 'later' | 'cycle'
}

/** 从分镜文档解析出的单镜结构，保留镜号、时长、接续、来源与提示词。 */
export interface StoryboardDocumentShot {
  readonly index: number
  readonly shotId?: ShotId
  readonly title?: string
  readonly duration?: StoryboardDuration
  readonly continues?: StoryboardContinuation
  readonly unreadContinuation?: StoryboardUnreadContinuation
  readonly source?: string
  readonly body: string
  readonly firstFrame?: string
  readonly raw: string
}

/** 分镜协议解析出的结构错误或温和提示。 */
export interface StoryboardParseError {
  readonly code: string
  readonly line: number
  readonly message: string
  readonly path?: string
  readonly shotIndex?: number
  readonly shotId?: ShotId
  readonly value?: string
}

/** 分镜文档解析结果。即使存在错误，仍返回全部可读镜头供人工修订。 */
export interface StoryboardParseResult {
  readonly ok: boolean
  readonly shots: readonly StoryboardDocumentShot[]
  readonly errors: readonly StoryboardParseError[]
  readonly warnings: readonly StoryboardParseError[]
}

/** 差量合并产生的单镜前后文本变更。 */
export interface StoryboardShotChange {
  readonly shotId: ShotId
  readonly before: string
  readonly after: string
}

/** 按镜号差量合并分镜草稿的结果。 */
export type MergeStoryboardResult =
  | { readonly outcome: 'merged'; readonly content: string; readonly changes: readonly StoryboardShotChange[] }
  | { readonly outcome: 'invalid'; readonly errors: readonly StoryboardParseError[] }

/** 分镜文档结构编辑的结果。 */
export type StoryboardEditResult =
  | { readonly ok: true; readonly content: string }
  | { readonly ok: false; readonly errors: readonly StoryboardParseError[] }

/** 插入或替换单个镜头时可指定的字段。 */
export interface StoryboardShotDraft {
  readonly title?: string
  readonly durationSeconds?: number
  readonly continues?: StoryboardContinuation | null
  readonly source?: string | null
  readonly body?: string
  readonly firstFrame?: string | null
}

/** 手改稿镜号修复结果。 */
export interface StoryboardIdRepair {
  readonly content: string
  /** 从上一版同位置恢复的缺失镜号数量。 */
  readonly restored: number
  /** 为新增或复制块新分配的镜号数量。 */
  readonly minted: number
}

/** 序列化单个分镜块所需的字段。 */
export interface FormatStoryboardShotInput {
  readonly index?: number
  readonly shotId?: ShotId
  readonly title?: string
  readonly duration?: StoryboardDuration
  readonly durationSeconds?: number
  readonly continues?: StoryboardContinuation
  readonly continuesLine?: string
  readonly source?: string
  readonly body: string
  readonly firstFrame?: string
}

const SINGLE_FENCE = /^\s*```(?:[a-zA-Z0-9_-]+)?[ \t]*\n([\s\S]*?)\n```\s*$/
const SHOT_HEADER = /^#shot\s+(\d+)(?:\s*\[(sh_[a-z0-9]{4,8})\])?(?:\s*[-:]\s*(.+))?$/i
const SHOT_HEADER_LINE = /^#shot\s+\d+(?:\s*\[sh_[a-z0-9]{4,8}\])?(?:\s*[-:]\s*.+)?$/gim
const DECORATED_SHOT_HEADER = /^([\t >*_#-]*)(#shot\b[^\r\n]*)/gim
const BODY_DELIMITER = /^[ \t]*---+[ \t]*$/m
const FIRST_FRAME_DELIMITER = /^[ \t]*---[ \t]*(?:keyframe|first_frame|首帧|关键帧)[ \t]*---[ \t]*$/i
const CONTINUATION_VALUE = /^\[?(sh_[a-z0-9]{4,8})\]?\s*(?:[|｜:：—–-]+\s*([\s\S]*))?$/i

const DURATION_KEYS = new Set(['duration', 'length', '时长', '时间', '镜头时长'])
const CONTINUATION_KEYS = new Set(['continues', 'continue', 'continuation', 'predecessor', '前驱', '接续', '承接'])
const SOURCE_KEYS = new Set(['source', 'origin', 'basis', '来源', '依据', '参考镜头', 'reference'])
const FIRST_FRAME_KEYS = new Set(['first_frame', 'keyframe', '首帧', '关键帧'])
const DURATION_WORDS = new Set(['default', 'auto', '默认', '自动', '缺省'])
const DURATION_NUMBER = /^(?:约|大约|大概|about|approx\.?|~|≈)?\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds|秒|秒钟)?$/
const DURATION_RANGE = /^(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*[-~～到至]\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds|秒|秒钟)?$/
const SHOT_ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

function isSettingKey(key: string): boolean {
  return DURATION_KEYS.has(key) || CONTINUATION_KEYS.has(key) || SOURCE_KEYS.has(key) || FIRST_FRAME_KEYS.has(key)
}

function lineNumberAt(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

function parseShotId(raw: string): ShotId | undefined {
  const normalized = raw.trim().toLowerCase()
  if (!STORYBOARD_SHOT_ID_PATTERN.test(normalized)) return undefined
  return ShotIdSchema.parse(normalized)
}

/**
 * 清除模型与中转层附带的不可见零宽标记并统一为 LF，同时保留行内 emoji 连接符。
 * @param input - 原始分镜文本。
 * @returns 清理后的 LF 文本。
 */
export function stripInvisibleMarks(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200B\u200C\u2060\uFEFF]/g, '')
    .replace(/^\u200D+|\u200D+$/gm, '')
}

function stripOuterFence(input: string): string {
  const text = stripInvisibleMarks(input)
  const match = SINGLE_FENCE.exec(text)
  return match?.[1] ?? text
}

/**
 * 解析分镜时长头字段，支持 `6s`、`6 秒`、`4.5s`、`4-8秒` 与 `default`/`默认`；拒绝 0 秒、负数或不可读文本。
 * @param value - 时长字段原文。
 * @returns 解析后的时长设置，无法识别时返回 `undefined`。
 */
export function readStoryboardDuration(value: string): StoryboardDuration | undefined {
  const normalized = value.trim().toLowerCase().replace(/[（(][^)）]*[)）]/g, '').replace(/[。.,，;；]+$/, '').trim()
  if (!normalized) return undefined
  if (DURATION_WORDS.has(normalized)) return { kind: 'default' }
  const single = DURATION_NUMBER.exec(normalized)
  if (single?.[1]) {
    const parsed = Number(single[1])
    if (!Number.isFinite(parsed) || parsed <= 0) return undefined
    return { kind: 'seconds', seconds: Math.max(1, Math.round(parsed)) }
  }
  const range = DURATION_RANGE.exec(normalized)
  if (range?.[1] && range[2]) {
    const left = Number(range[1])
    const right = Number(range[2])
    if (!Number.isFinite(left) || !Number.isFinite(right) || left <= 0 || right <= 0) return undefined
    return { kind: 'seconds', seconds: Math.max(1, Math.round((left + right) / 2)) }
  }
  return undefined
}

/**
 * 解析接续头字段 `sh_a1b2 | 接续依据`。
 * @param value - 接续字段原文。
 * @returns 规范化的接续目标与可选依据；不含合法镜号时返回 `undefined`。
 */
export function readStoryboardContinuation(value: string): StoryboardContinuation | undefined {
  const match = CONTINUATION_VALUE.exec(value.trim())
  if (!match?.[1]) return undefined
  const shotId = parseShotId(match[1])
  if (!shotId) return undefined
  const basis = match[2]?.trim()
  return { shotId, ...(basis ? { basis } : {}) }
}

/**
 * 按语言格式化单条接续头行。
 * @param continuation - 接续目标与可选依据。
 * @param locale - 目标语言，默认使用规范英文键。
 * @returns 单行接续声明。
 */
export function formatContinuationLine(continuation: StoryboardContinuation, locale: PromptLocale = 'en'): string {
  return locale === 'zh-Hans'
    ? `接续: ${continuation.shotId}${continuation.basis ? `｜${continuation.basis}` : ''}`
    : `continues: ${continuation.shotId}${continuation.basis ? ` | ${continuation.basis}` : ''}`
}

/**
 * 归一化修饰过的镜头标题（如 `**#shot 1 [sh_ab12]**`、`### 镜头 1 [SH_AB12]：开场`）与外层代码围栏。
 * 已规范的 `#shot` 行保持幂等。
 * @param input - 模型输出或手改分镜文本。
 * @returns 归一化后的分镜文本。
 */
export function normalizeStoryboardText(input: string): string {
  const text = stripOuterFence(input)
  return text.split('\n').map((line) => {
    const trimmed = line.trim()
    if (/^#shot\s+\d+(?:\s*\[sh_[a-z0-9]{4,8}\])?(?:\s*[-:]\s*.+)?$/i.test(trimmed) && line === line.trimStart()) {
      const normalizedId = line.trimEnd().replace(/\[(sh_[a-z0-9]{4,8})\]/i, (_, id: string) => `[${id.toLowerCase()}]`)
      return normalizedId
    }
    const match = /^[\t >*_-]*(?:#{1,6}|＃)\s*(?:shot|镜头|分镜|镜号)\s*(?:第\s*)?(\d+)\s*(?:镜|号)?(.*)$/i.exec(line)
    if (!match?.[1]) return line
    let rest = (match[2] ?? '').replace(/[*_\s]+$/, '').replace(/^[*_\s]+/, '')
    let id = ''
    const identity = /^\[(sh_[a-z0-9]{4,8})\]\s*/i.exec(rest)
    if (identity?.[1]) {
      id = ` [${identity[1].toLowerCase()}]`
      rest = rest.slice(identity[0].length)
    }
    rest = rest.replace(/^[-:：—–|]+\s*/, '').replace(/[*_]+$/, '').trim()
    return `#shot ${Number.parseInt(match[1], 10)}${id}${rest ? ` - ${rest}` : ''}`
  }).join('\n')
}

function splitBodyAndFirstFrame(sectionText: string): { body: string; firstFrame?: string } {
  const lines = sectionText.split('\n')
  const bodyLines: string[] = []
  const frameLines: string[] = []
  let inFrame = false
  for (const line of lines) {
    if (FIRST_FRAME_DELIMITER.test(line)) {
      inFrame = true
      continue
    }
    if (inFrame) frameLines.push(line)
    else bodyLines.push(line)
  }
  const body = bodyLines.join('\n').trim()
  const firstFrame = frameLines.join('\n').trim()
  return { body, ...(firstFrame ? { firstFrame } : {}) }
}

/**
 * 解析分镜文档并校验镜号唯一性、时长可读性及接续顺序/环。
 * 保留镜号、时长、接续、来源、正文提示词与可选首帧提示词。
 * @param input - 待解析的分镜文本。
 * @returns 解析出的镜头列表、结构错误和温和提示。
 */
export function parseStoryboardDocument(input: string): StoryboardParseResult {
  const text = stripOuterFence(input).trim()
  const headerMatches = [...text.matchAll(SHOT_HEADER_LINE)]
  const errors: StoryboardParseError[] = []
  const warnings: StoryboardParseError[] = []

  if (headerMatches.length === 0) {
    return {
      ok: false,
      shots: [],
      errors: [{
        code: 'missing_shot_header',
        line: 1,
        message: '分镜正文缺少至少一个 "#shot <n>" 镜头头。',
      }],
      warnings,
    }
  }

  const headerOffsets = new Set(headerMatches.map(match => match.index ?? 0))
  for (const decorated of text.matchAll(DECORATED_SHOT_HEADER)) {
    const offset = (decorated.index ?? 0) + (decorated[1]?.length ?? 0)
    if (headerOffsets.has(offset)) continue
    errors.push({
      code: decorated[1]?.length ? 'unanchored_shot_header' : 'invalid_shot_header',
      line: lineNumberAt(text, offset),
      message: decorated[1]?.length
        ? '"#shot <n>" 镜头头必须独占行首，不能带有外层列表或加粗修饰。'
        : '镜头头格式必须为 "#shot <n> [sh_xxxx]"（可选附加标题）。',
    })
  }

  const firstOffset = headerMatches[0]?.index ?? 0
  const preamble = text.slice(0, firstOffset)
  if (preamble.trim() && !errors.some(error => error.line < lineNumberAt(text, firstOffset))) {
    if (BODY_DELIMITER.test(preamble) || /\[sh_[a-z0-9]{4,8}\]/i.test(preamble) || /^\s*(?:duration|时长)\s*[:：]/im.test(preamble)) {
      errors.push({
        code: 'invalid_shot_header',
        line: 1,
        message: '首个镜头之前的内容包含分镜字段，但缺少 "#shot <n>" 镜头头。',
      })
    } else {
      warnings.push({
        code: 'preamble',
        line: 1,
        message: '首个 "#shot <n>" 之前的前置说明不属于任何镜头。',
      })
    }
  }

  interface MutableShot {
    index: number
    shotId?: ShotId
    title?: string
    duration?: StoryboardDuration
    continues?: StoryboardContinuation
    unreadContinuation?: StoryboardUnreadContinuation
    source?: string
    body: string
    firstFrame?: string
    raw: string
    line: number
    continuationLine?: number
  }

  const shots: MutableShot[] = []
  const seenNumbers = new Map<number, number>()
  const seenShotIds = new Map<ShotId, number>()

  for (const [matchIndex, match] of headerMatches.entries()) {
    const start = match.index ?? 0
    const next = headerMatches[matchIndex + 1]
    const end = next?.index ?? text.length
    const raw = text.slice(start, end).trim()
    const lines = raw.split('\n')
    const headerLine = lines[0] ?? ''
    const header = SHOT_HEADER.exec(headerLine.trim())
    const shotLine = lineNumberAt(text, start)
    if (!header?.[1]) {
      errors.push({
        code: 'invalid_shot_header',
        line: shotLine,
        message: '镜头头必须以 "#shot <正整数>" 开头。',
      })
      continue
    }

    const shotIndex = shots.length
    const ordinal = Number.parseInt(header[1], 10)
    if (ordinal <= 0) {
      errors.push({
        code: 'invalid_shot_number',
        line: shotLine,
        shotIndex,
        value: header[1],
        message: '镜头序号必须是正整数。',
      })
    } else if (seenNumbers.has(ordinal)) {
      errors.push({
        code: 'duplicate_shot_number',
        line: shotLine,
        shotIndex,
        value: String(ordinal),
        message: `镜头序号 #shot ${ordinal} 重复出现。`,
      })
    } else {
      seenNumbers.set(ordinal, shotIndex)
    }

    let shotId = header[2] ? parseShotId(header[2]) : undefined
    if (shotId && seenShotIds.has(shotId)) {
      errors.push({
        code: 'duplicate_shot_id',
        line: shotLine,
        shotIndex,
        shotId,
        value: shotId,
        message: `稳定镜号 "${shotId}" 重复出现。`,
      })
      shotId = undefined
    } else if (shotId) {
      seenShotIds.set(shotId, shotIndex)
    }

    const rest = lines.slice(1).join('\n')
    const delimiterMatch = BODY_DELIMITER.exec(rest)
    let delimiterIndex = delimiterMatch?.index ?? -1
    let delimiterLength = delimiterMatch?.[0].length ?? 0
    if (delimiterIndex < 0) {
      const restLines = rest.split('\n')
      let settings = 0
      while (settings < restLines.length) {
        const settingMatch = /^\s*([^:：\s]{1,20})\s*[:：]/.exec(restLines[settings] ?? '')
        if (!settingMatch?.[1] || !isSettingKey(settingMatch[1].toLowerCase())) break
        settings += 1
      }
      delimiterIndex = restLines.slice(0, settings).join('\n').length
      delimiterLength = 0
      warnings.push({
        code: 'missing_delimiter',
        line: shotLine + 1,
        shotIndex,
        ...(shotId && { shotId }),
        message: '镜头缺少 "---" 分隔线，已从正文上方读取头字段。',
      })
    }

    const headerBlock = rest.slice(0, delimiterIndex)
    const extraHeaderLines: string[] = []
    const split = splitBodyAndFirstFrame(rest.slice(delimiterIndex + delimiterLength))
    let body = split.body
    let firstFrame = split.firstFrame

    if (delimiterIndex >= 0 && (/^\s*(?:duration|时长)\s*[:：]/im.test(body) || /^\s*(?:\d+\s*)?\[sh_[a-z0-9]{4,8}\]/im.test(body))) {
      errors.push({
        code: 'invalid_shot_header',
        line: shotLine + 1,
        shotIndex,
        ...(shotId && { shotId }),
        message: '镜头正文中出现疑似缺少 "#shot <n>" 头的另一镜头块。',
      })
    }

    let duration: StoryboardDuration | undefined
    let continues: StoryboardContinuation | undefined
    let unreadContinuation: StoryboardUnreadContinuation | undefined
    let continuationLineNumber: number | undefined
    let source: string | undefined
    let headerFirstFrame: string | undefined

    for (const [offset, headerText] of headerBlock.split('\n').entries()) {
      const trimmed = headerText.trim()
      if (!trimmed) continue
      const line = shotLine + 1 + offset
      const separator = /[:：]/.exec(trimmed)
      const key = separator ? trimmed.slice(0, separator.index).trim().toLowerCase() : ''
      const value = separator ? trimmed.slice(separator.index + 1).trim() : ''

      if (separator && DURATION_KEYS.has(key)) {
        const parsedDuration = readStoryboardDuration(value)
        if (parsedDuration) {
          duration = parsedDuration
        } else {
          errors.push({
            code: 'invalid_duration',
            line,
            path: 'duration',
            shotIndex,
            ...(shotId && { shotId }),
            value,
            message: '镜头时长格式无效。',
          })
        }
        continue
      }

      if (separator && CONTINUATION_KEYS.has(key)) {
        continuationLineNumber = line
        const parsedContinuation = readStoryboardContinuation(value)
        if (!parsedContinuation) {
          unreadContinuation = { written: value, reason: 'no_shot_id' }
          errors.push({
            code: 'invalid_predecessor',
            line,
            path: 'continues',
            shotIndex,
            ...(shotId && { shotId }),
            value,
            message: '接续字段未包含合法的 [sh_xxxx] 镜号。',
          })
        } else {
          continues = parsedContinuation
        }
        continue
      }

      if (separator && SOURCE_KEYS.has(key)) {
        if (value) source = value
        continue
      }

      if (separator && FIRST_FRAME_KEYS.has(key)) {
        if (value) headerFirstFrame = value
        continue
      }

      extraHeaderLines.push(trimmed)
      warnings.push({
        code: 'header_kept_as_text',
        line,
        ...(key && { path: key }),
        shotIndex,
        ...(shotId && { shotId }),
        message: '"---" 上方的非协议行已保留到镜头正文。',
      })
    }

    if (extraHeaderLines.length > 0) {
      body = [extraHeaderLines.join('\n'), body].filter(Boolean).join('\n')
    }
    if (!firstFrame && headerFirstFrame) {
      firstFrame = headerFirstFrame
    }

    shots.push({
      index: ordinal,
      ...(shotId && { shotId }),
      ...(header[3]?.trim() && { title: header[3].trim() }),
      ...(duration && { duration }),
      ...(continues && { continues }),
      ...(unreadContinuation && { unreadContinuation }),
      ...(source && { source }),
      body,
      ...(firstFrame && { firstFrame }),
      raw,
      line: shotLine,
      ...(continuationLineNumber !== undefined && { continuationLine: continuationLineNumber }),
    })
  }

  // 与 @hua/compiler/src/shot-order.ts 保持一致：先定位缺失前驱，再检测自环与多镜环，最后检测后向引用。
  const predecessors = new Map<number, number>()
  for (const [shotIndex, shot] of shots.entries()) {
    if (!shot.continues) continue
    const targetIndex = seenShotIds.get(shot.continues.shotId)
    if (targetIndex === undefined) {
      const written = formatContinuationLine(shot.continues, 'en').slice('continues: '.length)
      shot.unreadContinuation = { written, reason: 'missing' }
      errors.push({
        code: 'missing_predecessor',
        line: shot.continuationLine ?? shot.line + 1,
        path: 'continues',
        shotIndex,
        ...(shot.shotId && { shotId: shot.shotId }),
        value: shot.continues.shotId,
        message: '接续目标镜号在当前分镜中不存在。',
      })
      delete shot.continues
    } else {
      predecessors.set(shotIndex, targetIndex)
    }
  }

  const cycleMembers = new Set<number>()
  const visited = new Set<number>()
  for (let start = 0; start < shots.length; start += 1) {
    if (visited.has(start)) continue
    const path: number[] = []
    const positions = new Map<number, number>()
    let cursor: number | undefined = start
    while (cursor !== undefined && !visited.has(cursor) && !positions.has(cursor)) {
      positions.set(cursor, path.length)
      path.push(cursor)
      cursor = predecessors.get(cursor)
    }
    if (cursor !== undefined) {
      const cycleStart = positions.get(cursor)
      if (cycleStart !== undefined) {
        for (const member of path.slice(cycleStart)) cycleMembers.add(member)
      }
    }
    for (const node of path) visited.add(node)
  }

  for (const [shotIndex, shot] of shots.entries()) {
    const targetIndex = predecessors.get(shotIndex)
    if (targetIndex === undefined || !shot.continues) continue
    if (cycleMembers.has(shotIndex)) {
      const written = formatContinuationLine(shot.continues, 'en').slice('continues: '.length)
      shot.unreadContinuation = { written, reason: targetIndex === shotIndex ? 'itself' : 'cycle' }
      errors.push({
        code: 'predecessor_cycle',
        line: shot.continuationLine ?? shot.line + 1,
        path: 'continues',
        shotIndex,
        ...(shot.shotId && { shotId: shot.shotId }),
        value: shot.continues.shotId,
        message: '接续关系存在自环或循环依赖。',
      })
      delete shot.continues
    } else if (targetIndex > shotIndex) {
      const written = formatContinuationLine(shot.continues, 'en').slice('continues: '.length)
      shot.unreadContinuation = { written, reason: 'later' }
      errors.push({
        code: 'forward_predecessor',
        line: shot.continuationLine ?? shot.line + 1,
        path: 'continues',
        shotIndex,
        ...(shot.shotId && { shotId: shot.shotId }),
        value: shot.continues.shotId,
        message: '接续目标必须位于当前镜头之前。',
      })
      delete shot.continues
    }
  }

  const resultShots: StoryboardDocumentShot[] = shots.map(({ line: _line, continuationLine: _contLine, ...shot }) => shot)
  return {
    ok: errors.length === 0,
    shots: resultShots,
    errors,
    warnings,
  }
}

/**
 * 渲染单个分镜块为固定规范格式，保留镜号、标题、时长、接续、来源、正文提示词与可选首帧提示词。
 * @param shot - 单镜结构字段。
 * @returns 规范格式的单镜文本块。
 */
export function renderStoryboardShot(shot: FormatStoryboardShotInput): string {
  const index = shot.index ?? 1
  const idPart = shot.shotId ? ` [${shot.shotId}]` : ''
  const title = shot.title?.trim()
  const titlePart = title ? ` - ${title}` : ''
  const durationLine = shot.duration
    ? (shot.duration.kind === 'default' ? 'duration: default' : `duration: ${shot.duration.seconds}s`)
    : shot.durationSeconds !== undefined
      ? `duration: ${shot.durationSeconds}s`
      : 'duration: default'
  const continuesLine = shot.continuesLine
    ?? (shot.continues ? formatContinuationLine(shot.continues, 'en') : undefined)
  const source = shot.source?.trim()
  const firstFrame = shot.firstFrame?.trim()
  return [
    `#shot ${index}${idPart}${titlePart}`,
    durationLine,
    ...(continuesLine ? [continuesLine] : []),
    ...(source ? [`source: ${source}`] : []),
    '---',
    shot.body.trim(),
    ...(firstFrame ? ['--- keyframe ---', firstFrame] : []),
  ].join('\n')
}

/**
 * 将镜头列表按顺序序列化为固定分镜文档格式，可无损往返解析并被编译器直接消费。
 * @param shots - 有序分镜列表。
 * @returns 规范化的分镜文档正文。
 */
export function formatStoryboardDocument(shots: readonly FormatStoryboardShotInput[]): string {
  return shots
    .map((shot, position) => renderStoryboardShot({ ...shot, index: shot.index ?? position + 1 }))
    .join('\n\n')
}

/**
 * 生成一个随机稳定镜号（`sh_` 加 6 位小写字母/数字）。
 * @returns 品牌化的稳定 `ShotId`。
 */
export function createStoryboardShotId(): ShotId {
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  let suffix = ''
  for (const byte of bytes) {
    suffix += SHOT_ID_ALPHABET[byte % SHOT_ID_ALPHABET.length]
  }
  return ShotIdSchema.parse(`sh_${suffix}`)
}

/**
 * 为缺失 `[sh_xxxx]` 的镜头头确定性补齐稳定镜号，原样保留已有镜号与全部正文。
 * @param text - 原始分镜文本。
 * @param createId - 可选镜号生成器，测试可注入确定性序列。
 * @returns 所有镜头头均含唯一稳定镜号的分镜文本。
 */
export function ensureStoryboardShotIds(
  text: string,
  createId: () => string = createStoryboardShotId,
): string {
  const normalized = normalizeStoryboardText(text)
  const seen = new Set<string>()
  for (const match of normalized.matchAll(/\[(sh_[a-z0-9]{4,8})\]/gi)) {
    if (match[1]) seen.add(match[1].toLowerCase())
  }
  const uniqueId = (): ShotId => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = parseShotId(createId())
      if (candidate && !seen.has(candidate)) {
        seen.add(candidate)
        return candidate
      }
    }
    throw new Error('Could not allocate a unique storyboard shot id.')
  }
  return normalized
    .split('\n')
    .map((line) => {
      const header = /^(\s*#shot\s+\d+)(\s*\[sh_[a-z0-9]{4,8}\])?(.*)$/i.exec(line)
      if (!header || header[2]) return line
      return `${header[1]} [${uniqueId()}]${header[3] ?? ''}`
    })
    .join('\n')
}

function shotSpans(text: string): Array<{ start: number; end: number }> {
  const matches = [...text.matchAll(SHOT_HEADER_LINE)]
  return matches.map((match, index) => ({
    start: match.index ?? 0,
    end: matches[index + 1]?.index ?? text.length,
  }))
}

/**
 * 按文档出现顺序重排 `#shot <n>` 显示序号，不改动任何 `[sh_xxxx]` 稳定镜号。
 * @param text - 分镜文本。
 * @returns 序号从 1 连续递增的分镜文本。
 */
export function renumberStoryboardShots(text: string): string {
  let ordinal = 0
  return text.replace(/^#shot\s+\d+/gim, () => `#shot ${++ordinal}`)
}

/**
 * 在人工手改分镜时保持稳定镜号连续：
 * - 手改删掉 `[sh_xxxx]` 时从上一版未被占用的镜号恢复；
 * - 复制镜头导致的重复 `[sh_xxxx]` 为副本分配新镜号；
 * - 未改动文档逐字节不变。
 * @param previous - 手改前的分镜文本。
 * @param next - 手改后的分镜文本。
 * @param createId - 可选镜号生成器。
 * @returns 修复后的分镜文本及恢复/新分配计数。
 */
export function repairStoryboardShotIds(
  previous: string,
  next: string,
  createId: () => string = createStoryboardShotId,
): StoryboardIdRepair {
  const normalized = normalizeStoryboardText(next)
  const previousShots = parseStoryboardDocument(previous).shots
  const nextShots = parseStoryboardDocument(normalized).shots
  const spans = shotSpans(normalized)
  const claimed = new Set<string>()
  const reserved = new Set(nextShots.flatMap(shot => shot.shotId ? [shot.shotId] : []))
  const available = previousShots.flatMap(shot => shot.shotId ? [shot.shotId] : [])
  let restored = 0
  let minted = 0

  const assign = (shot: StoryboardDocumentShot): ShotId | undefined => {
    if (shot.shotId && !claimed.has(shot.shotId)) {
      claimed.add(shot.shotId)
      return undefined
    }
    const inherited = available.find(id => !claimed.has(id) && !reserved.has(id))
    const replacement = inherited && !shot.shotId ? inherited : undefined
    if (replacement) {
      claimed.add(replacement)
      restored += 1
      return replacement
    }
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = parseShotId(createId())
      if (candidate && !claimed.has(candidate) && !reserved.has(candidate) && !available.includes(candidate)) {
        claimed.add(candidate)
        minted += 1
        return candidate
      }
    }
    throw new Error('Could not allocate a unique shot identity.')
  }

  let content = ''
  let cursor = 0
  for (const [index, shot] of nextShots.entries()) {
    const span = spans[index]
    if (!span) continue
    const assigned = assign(shot)
    content += normalized.slice(cursor, span.start)
    const block = normalized.slice(span.start, span.end)
    content += assigned
      ? block.replace(/^(\s*#shot\s+\d+)(\s*\[sh_[a-z0-9]{4,8}\])?/i, `$1 [${assigned}]`)
      : block
    cursor = span.end
  }
  content += normalized.slice(cursor)
  return { content, restored, minted }
}

/**
 * 按稳定镜号将差量修改合并回当前分镜文档，保留未改镜头原样并在目标镜头紧后插入拆出的续镜。
 * @param currentContent - 当前分镜全文。
 * @param differentialContent - 差量修改的 `#shot` 块。
 * @param targetIds - 可选允许修改的目标镜号集合。
 * @param options - 是否允许在目标镜头后拆出新续镜。
 * @returns 合并后的全文与变更列表，或结构错误。
 */
export function mergeStoryboardByShotId(
  currentContent: string,
  differentialContent: string,
  targetIds?: readonly string[],
  options: { readonly allowTargetedSplits?: boolean } = {},
): MergeStoryboardResult {
  const current = parseStoryboardDocument(currentContent)
  const differential = parseStoryboardDocument(differentialContent)
  const errors = [...current.errors, ...differential.errors]
  if (errors.length > 0) return { outcome: 'invalid', errors }

  const currentById = new Map(current.shots.flatMap(shot => shot.shotId ? [[shot.shotId, shot] as const] : []))
  let incoming = [...differential.shots]

  if (targetIds) {
    const normalizedTargets = targetIds.map(id => id.toLowerCase())
    const missing = normalizedTargets.find(id => !currentById.has(id as ShotId) || !incoming.some(shot => shot.shotId === id))
    if (missing) {
      return {
        outcome: 'invalid',
        errors: [{ code: 'shot_not_found', line: 1, message: `目标分镜镜号 "${missing}" 不存在或未在修订稿中返回。` }],
      }
    }
    if (!options.allowTargetedSplits && incoming.some(shot => shot.shotId && !currentById.has(shot.shotId))) {
      return {
        outcome: 'invalid',
        errors: [{ code: 'invalid_shot_header', line: 1, message: '定向修订不允许新增镜头。' }],
      }
    }
    const targetSet = new Set(normalizedTargets)
    let followsTarget = false
    const scoped: StoryboardDocumentShot[] = []
    for (const shot of incoming) {
      if (!shot.shotId) {
        return {
          outcome: 'invalid',
          errors: [{ code: 'missing_shot_id', line: 1, message: '每个修订或拆出的镜头必须保留 [sh_xxxx] 镜号。' }],
        }
      }
      const previous = currentById.get(shot.shotId)
      if (previous) {
        followsTarget = targetSet.has(shot.shotId)
        if (followsTarget) {
          scoped.push({ ...shot, raw: shot.raw.replace(/^#shot\s+\d+/i, `#shot ${previous.index}`) })
        }
      } else if (options.allowTargetedSplits && followsTarget) {
        scoped.push(shot)
      } else {
        return {
          outcome: 'invalid',
          errors: [{ code: 'invalid_shot_header', line: 1, message: '拆出的续镜必须紧随目标镜头之后。' }],
        }
      }
    }
    incoming = scoped
  }

  const identifiedIncoming: (StoryboardDocumentShot & { readonly shotId: ShotId })[] = []
  for (const shot of incoming) {
    if (!shot.shotId) {
      return {
        outcome: 'invalid',
        errors: [{ code: 'missing_shot_id', line: 1, message: '差量分镜块必须保留稳定镜号。' }],
      }
    }
    identifiedIncoming.push({ ...shot, shotId: shot.shotId })
  }

  let content = currentContent
  const renderedById = new Map([...currentById].map(([id, shot]) => [id, shot.raw]))

  for (const shot of identifiedIncoming) {
    const { shotId } = shot
    const previous = currentById.get(shotId)
    if (!previous || previous.raw === shot.raw) continue
    const offset = content.indexOf(previous.raw)
    if (offset < 0) {
      return {
        outcome: 'invalid',
        errors: [{ code: 'merge_source_missing', line: 1, message: `无法定位当前分镜中的镜头 "${shotId}"。` }],
      }
    }
    content = `${content.slice(0, offset)}${shot.raw}${content.slice(offset + previous.raw.length)}`
    renderedById.set(shotId, shot.raw)
  }

  let precedingId: ShotId | undefined
  let inserted = false
  for (const [index, shot] of identifiedIncoming.entries()) {
    const { shotId } = shot
    if (!currentById.has(shotId)) {
      const nextExisting = identifiedIncoming.slice(index + 1).find(candidate => currentById.has(candidate.shotId))
      const anchor = precedingId ? renderedById.get(precedingId) : nextExisting ? renderedById.get(nextExisting.shotId) : undefined
      if (anchor) {
        const offset = content.indexOf(anchor)
        const position = precedingId ? offset + anchor.length : offset
        const addition = precedingId ? `\n\n${shot.raw}` : `${shot.raw}\n\n`
        content = `${content.slice(0, position)}${addition}${content.slice(position)}`
      } else {
        content = `${content.trimEnd()}\n\n${shot.raw}`
      }
      renderedById.set(shotId, shot.raw)
      inserted = true
    }
    precedingId = shotId
  }

  if (inserted) content = renumberStoryboardShots(content)

  const merged = parseStoryboardDocument(content)
  if (!merged.ok) return { outcome: 'invalid', errors: merged.errors }

  const changes = merged.shots.flatMap((shot): StoryboardShotChange[] => {
    if (!shot.shotId) return []
    const before = currentById.get(shot.shotId)?.raw ?? ''
    return before === shot.raw ? [] : [{ shotId: shot.shotId, before, after: shot.raw }]
  })
  return { outcome: 'merged', content, changes }
}

function finishEdit(content: string, original: string): StoryboardEditResult {
  if (!content.trim()) return { ok: true, content: '' }
  const normalized = `${renumberStoryboardShots(content).trim()}\n`
  const parsed = parseStoryboardDocument(normalized)
  if (parsed.ok) return { ok: true, content: normalized }
  const before = parseStoryboardDocument(original).errors
  const introduced = parsed.errors.filter(error =>
    parsed.errors.filter(other => other.code === error.code).length
    > before.filter(other => other.code === error.code).length)
  return introduced.length > 0 ? { ok: false, errors: introduced } : { ok: true, content: normalized }
}

function headerLineMatching(raw: string, pattern: RegExp): string | undefined {
  const header = raw.split(BODY_DELIMITER)[0] ?? ''
  return header.split('\n').map(line => line.trim()).find(line => pattern.test(line))
}

/**
 * 按稳定镜号删除分镜块并重排剩余镜头的显示序号。
 * @param text - 原分镜文本。
 * @param shotIds - 待删除的稳定镜号列表。
 * @returns 删除并重排后的文本，或未找到目标时的错误。
 */
export function removeStoryboardShots(text: string, shotIds: readonly string[]): StoryboardEditResult {
  const parsed = parseStoryboardDocument(text)
  const doomed = new Set(shotIds.map(id => id.toLowerCase()))
  const spans = shotSpans(text)
  const keep = parsed.shots.flatMap((shot, index) => {
    const span = spans[index]
    return !span || (shot.shotId && doomed.has(shot.shotId)) ? [] : [text.slice(span.start, span.end).trim()]
  })
  if (keep.length === parsed.shots.length) {
    return { ok: false, errors: [{ code: 'shot_not_found', line: 1, message: '未找到匹配的待删除镜头。' }] }
  }
  const preamble = spans[0] ? text.slice(0, spans[0].start).trim() : ''
  return finishEdit([...(preamble ? [preamble] : []), ...keep].join('\n\n'), text)
}

/**
 * 在指定镜头之后（或文末）插入新镜头并分配唯一稳定镜号。
 * @param text - 原分镜文本。
 * @param options - 插入锚点、可选镜号生成器与初始字段。
 * @returns 更新后的分镜文本与新镜号，或锚点缺失错误。
 */
export function insertStoryboardShot(
  text: string,
  options: { readonly afterShotId?: string; readonly createId?: () => string; readonly draft?: StoryboardShotDraft } = {},
): StoryboardEditResult & { readonly shotId?: ShotId } {
  const parsed = parseStoryboardDocument(text)
  const spans = shotSpans(text)
  const used = new Set(parsed.shots.flatMap(shot => shot.shotId ? [shot.shotId] : []))
  const createId = options.createId ?? createStoryboardShotId
  let shotId: ShotId | undefined
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = parseShotId(createId())
    if (candidate && !used.has(candidate)) {
      shotId = candidate
      break
    }
  }
  if (!shotId) {
    return { ok: false, errors: [{ code: 'duplicate_shot_id', line: 1, message: '无法为新镜头分配唯一镜号。' }] }
  }
  const block = renderStoryboardShot({
    shotId,
    body: options.draft?.body ?? '',
    ...(options.draft?.durationSeconds !== undefined && { durationSeconds: options.draft.durationSeconds }),
    ...(options.draft?.title && { title: options.draft.title }),
    ...(options.draft?.continues && { continues: options.draft.continues }),
    ...(options.draft?.source && { source: options.draft.source }),
    ...(options.draft?.firstFrame && { firstFrame: options.draft.firstFrame }),
  })
  const afterIndex = options.afterShotId
    ? parsed.shots.findIndex(shot => shot.shotId === options.afterShotId?.toLowerCase())
    : parsed.shots.length - 1
  if (options.afterShotId && afterIndex < 0) {
    return { ok: false, errors: [{ code: 'shot_not_found', line: 1, message: '指定的插入锚点镜头不存在。' }] }
  }
  const anchor = afterIndex >= 0 ? spans[afterIndex] : undefined
  const content = anchor
    ? `${text.slice(0, anchor.end).trim()}\n\n${block}\n\n${text.slice(anchor.end).trim()}`
    : `${text.trim()}\n\n${block}`
  const result = finishEdit(content, text)
  return result.ok ? { ...result, shotId } : result
}

/**
 * 原地替换单个镜头的正文、时长、标题、接续、来源或首帧，保留其稳定镜号与邻近镜头不变。
 * @param text - 原分镜文本。
 * @param shotId - 目标镜头的稳定镜号。
 * @param draft - 修订字段；未提供的 `continues`/`source`/`firstFrame` 沿用原镜头值，传 `null` 显式清除。
 * @returns 替换后的分镜文本，或目标不存在/非法注入时的错误。
 */
export function replaceStoryboardShot(
  text: string,
  shotId: string,
  draft: StoryboardShotDraft & { readonly body: string },
): StoryboardEditResult {
  const targetId = parseShotId(shotId)
  if (!targetId) {
    return { ok: false, errors: [{ code: 'shot_not_found', line: 1, message: `镜号 "${shotId}" 格式无效。` }] }
  }
  const parsed = parseStoryboardDocument(text)
  const index = parsed.shots.findIndex(shot => shot.shotId === targetId)
  const spans = shotSpans(text)
  const span = spans[index]
  const current = parsed.shots[index]
  if (index < 0 || !span || !current) {
    return { ok: false, errors: [{ code: 'shot_not_found', line: 1, message: `未找到镜号为 "${targetId}" 的镜头。` }] }
  }
  const keptContinuesLine = draft.continues === undefined
    ? headerLineMatching(current.raw, /^(?:continues|continue|continuation|predecessor|前驱|接续|承接)\s*[:：]/i)
    : undefined
  const continuesLine = draft.continues
    ? formatContinuationLine(draft.continues, /[\u4e00-\u9fff]/.test(text) ? 'zh-Hans' : 'en')
    : keptContinuesLine
  const source = draft.source === undefined ? current.source : (draft.source ?? undefined)
  const firstFrame = draft.firstFrame === undefined ? current.firstFrame : (draft.firstFrame ?? undefined)
  const block = renderStoryboardShot({
    shotId: targetId,
    body: draft.body.trim(),
    ...(draft.durationSeconds !== undefined && { durationSeconds: draft.durationSeconds }),
    ...(draft.title?.trim() && { title: draft.title.trim() }),
    ...(continuesLine && { continuesLine }),
    ...(source && { source }),
    ...(firstFrame && { firstFrame }),
  })
  const replacement = parseStoryboardDocument(block)
  const standaloneErrors = replacement.errors.filter(error => error.code !== 'missing_predecessor')
  if (standaloneErrors.length > 0) {
    return { ok: false, errors: standaloneErrors }
  }
  if (replacement.shots.length !== 1 || /[\r\n]/.test(draft.title ?? '') || /[\r\n]/.test(source ?? '')) {
    return {
      ok: false,
      errors: [{ code: 'invalid_shot_header', line: 1, message: '单镜编辑必须仅包含一个镜头，且标题和来源为单行。' }],
    }
  }
  return finishEdit(`${text.slice(0, span.start)}${block}\n\n${text.slice(span.end)}`, text)
}
