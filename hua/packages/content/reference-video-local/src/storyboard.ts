/** REF 使用 CHN 的镜头头、正文和首帧段。来源保留整数毫秒，生成时长按 CHN 取整。 */
import { isDeepStrictEqual } from 'node:util'
import { formatStoryboardDocument, parseStoryboardDocument } from '@hua/chains'
import type { ShotId } from '@hua/contracts'
import { ReferenceVideoError, ShotSchema, type Shot } from '@hua/reference-video'
import { z } from 'zod'

/** DOC 原文中的行号从 1 开始，无法确定镜号时仍可定位。 */
export class StoryboardReadError extends ReferenceVideoError {
  constructor(readonly line: number, shotId?: ShotId, cause?: unknown) {
    super('HUA_REF_INVALID_SHOT', { ...(shotId && { shotId }), cause })
  }
}

const source = z.strictObject({
  startMs: z.int(), endMs: z.int(), frameMs: z.array(z.int()), limitations: z.array(z.string()),
})

/**
 * @param shot - 已合并所有字段修改的镜头。
 * @returns 与 CHN 一致的首帧表示。保留非空原文供往返校验。
 */
export function normalizeFirstFrame(shot: Shot): Shot {
  if (!('imagePrompt' in shot) || (shot.imagePrompt !== '' && shot.imagePrompt !== undefined)) return shot
  const { imagePrompt: _imagePrompt, ...rest } = shot
  return rest
}

function render(shots: readonly Shot[]): string {
  return formatStoryboardDocument(shots.map(shot => {
    const { startMs, endMs, frameMs, limitations } = shot
    return {
      shotId: shot.shotId,
      durationSeconds: Math.max(1, Math.round((endMs - startMs) / 1000)),
      source: JSON.stringify({ startMs, endMs, frameMs, limitations }),
      body: [
        `景别：${shot.framing}`, `运镜：${shot.camera}`, `动作：${shot.action}`, `转场：${shot.transition}`,
        `引用：${JSON.stringify(shot.refs)}`, `视频提示词：${shot.videoPrompt}`,
      ].join('\n'),
      ...(shot.imagePrompt !== undefined && { firstFrame: shot.imagePrompt }),
    }
  }))
}

function legacyShots(content: string): Shot[] {
  try {
    return ShotSchema.array().parse(JSON.parse(content))
  } catch (cause) {
    throw new StoryboardReadError(1, undefined, cause)
  }
}

function readAt<T>(line: number, shotId: ShotId, parse: () => T): T {
  try {
    return parse()
  } catch (cause) {
    throw new StoryboardReadError(line, shotId, cause)
  }
}

function readBody(body: string, firstLine: number, shotId: ShotId) {
  const lines = body.split('\n')
  let index = 0
  let label = '景别：'
  if (!body.startsWith(label)) throw new StoryboardReadError(firstLine, shotId)

  function until(next: string) {
    const start = index
    index++
    while (index < lines.length && !lines[index]?.startsWith(next)) index++
    if (index === lines.length) {
      // 字段可跨行。标签损坏时优先指向下一行形似标签的原文。
      const name = next.slice(0, -1)
      const suspect = lines.findIndex((line, i) => i > start && (line.startsWith(name) || /^[^：:\s]+[：:]/.test(line)))
      throw new StoryboardReadError(firstLine + (suspect < 0 ? start + 1 : suspect), shotId)
    }
    const value = lines.slice(start, index).join('\n').slice(label.length)
    label = next
    return value
  }

  const framing = until('运镜：')
  const camera = until('动作：')
  const action = until('转场：')
  const transition = until('引用：')
  const refsLine = firstLine + index
  const written = until('视频提示词：')
  const refs = readAt(refsLine, shotId, () => z.array(z.string()).parse(JSON.parse(written)))
  const videoPrompt = lines.slice(index).join('\n').slice(label.length)
  if (!videoPrompt.trim()) throw new StoryboardReadError(firstLine + index, shotId)
  return { framing, camera, action, transition, refs, videoPrompt }
}

/**
 * @param content - DOC 全文，兼容 REF-1 的镜头数组。
 * @returns 可无损重建的镜头。CHN 容错读取的附注、改写或遗漏均阻止覆盖。
 */
export function readStoryboard(content: string): Shot[] {
  if (content === '') return []
  if (content.trimStart().startsWith('[')) return legacyShots(content)
  const parsed = parseStoryboardDocument(content)
  const error = parsed.errors[0] ?? parsed.warnings[0]
  if (error) throw new StoryboardReadError(error.line, error.shotId)
  const original = content.split('\n')
  const starts: number[] = []
  let cursor = 0
  const shots = parsed.shots.map(({ shotId, source: metadata, body, firstFrame, raw }) => {
    // CHN 的 raw 去掉了镜间空行，按 DOC 原文推进到下一镜。
    while (original[cursor]?.trim() === '') cursor++
    const line = cursor + 1
    starts.push(line)
    const lines = raw.split('\n')
    cursor += lines.length
    if (!shotId) throw new StoryboardReadError(line)
    const delimiter = lines.findIndex(text => /^---+$/.test(text.trim()))
    const sourceIndex = lines.findLastIndex((text, i) => i > 0 && i < delimiter
      && (metadata ? text.trimEnd().endsWith(metadata) : /^source\s*[:：]/i.test(text.trim())))
    const sourceLine = line + Math.max(0, sourceIndex)
    if (!metadata) throw new StoryboardReadError(sourceLine, shotId)
    const range = readAt(sourceLine, shotId, () => source.parse(JSON.parse(metadata)))
    let first = delimiter + 1
    while (lines[first]?.trim() === '') first++
    const fields = readBody(body, line + first, shotId)
    return readAt(sourceLine, shotId, () => ShotSchema.parse({
      ...range, shotId, ...fields, ...(firstFrame !== undefined && { imagePrompt: firstFrame }),
    }))
  })
  const canonical = render(shots)
  if (canonical !== content) {
    const expected = canonical.split('\n')
    let index = 0
    while (original[index] === expected[index]) index++
    const shotIndex = starts.findLastIndex(start => start <= index + 1)
    throw new StoryboardReadError(index + 1, shots[shotIndex]?.shotId)
  }
  return shots
}

/**
 * @param shots - 已按时间排序的整稿。
 * @returns CHN 可直接读取的分镜全文，拒绝会改变字段或插入镜头的提示词。
 */
export function writeStoryboard(shots: readonly Shot[]): string {
  const normalized = shots.map(normalizeFirstFrame)
  const content = render(normalized)
  const decoded = readStoryboard(content)
  for (const [index, shot] of normalized.entries()) {
    if (!isDeepStrictEqual(decoded[index], shot)) throw new ReferenceVideoError('HUA_REF_INVALID_SHOT', { shotId: shot.shotId })
  }
  return content
}
