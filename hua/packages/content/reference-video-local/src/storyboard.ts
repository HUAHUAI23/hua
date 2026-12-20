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
  let line = 1
  const shots = parsed.shots.map(({ shotId, source: metadata, body, firstFrame, raw }) => {
    if (!metadata || !shotId) throw new StoryboardReadError(line, shotId)
    let offset = '景别：'.length
    function until(label: string) {
      const end = body.indexOf(label, offset)
      if (end < 0) throw new StoryboardReadError(line + 4, shotId)
      const value = body.slice(offset, end)
      offset = end + label.length
      return value
    }
    const framing = until('\n运镜：')
    const camera = until('\n动作：')
    const action = until('\n转场：')
    const transition = until('\n引用：')
    const refs = until('\n视频提示词：')
    try {
      const shot = ShotSchema.parse({
        ...source.parse(JSON.parse(metadata)), shotId, framing, camera, action, transition,
        refs: z.array(z.string()).parse(JSON.parse(refs)), videoPrompt: body.slice(offset),
        ...(firstFrame !== undefined && { imagePrompt: firstFrame }),
      })
      line += raw.split('\n').length + 1
      return shot
    } catch (cause) {
      throw new StoryboardReadError(line, shotId, cause)
    }
  })
  const canonical = render(shots)
  if (canonical !== content) {
    const original = content.split('\n')
    const expected = canonical.split('\n')
    let index = 0
    while (original[index] === expected[index]) index++
    throw new StoryboardReadError(index + 1)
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
