/** 分镜修改只作用于当前 DOC 的副本。候选只可插入，不能替换已有镜头。 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { STORYBOARD_SHOT_ID_PATTERN } from '@hua/chains'
import { extractReferences, ReferenceTokenSchema, ShotIdSchema, type ShotId } from '@hua/contracts'
import {
  ReferenceVideoError, ShotSchema, type Reference, type RefRunId, type Shot, type ShotEdit,
} from '@hua/reference-video'
import { checkTimeline } from './page.ts'
import { normalizeFirstFrame, writeStoryboard } from './storyboard.ts'

function invalid(shotId: ShotId): never {
  throw new ReferenceVideoError('HUA_REF_INVALID_SHOT', { shotId })
}

function validate(shot: Shot): void {
  if (!STORYBOARD_SHOT_ID_PATTERN.test(shot.shotId) || !ShotSchema.safeParse(shot).success
    || shot.frameMs.some((ms, i) => ms <= (shot.frameMs[i - 1] ?? -1))) invalid(shot.shotId)
}

function validateRefs(shot: Shot, resolve: (token: string) => boolean): void {
  const { framing, camera, action, transition, videoPrompt, imagePrompt, refs, shotId } = shot
  for (const ref of refs) {
    if (!ref.trim() || (ref.includes('@') && !ReferenceTokenSchema.safeParse(ref).success)) invalid(shotId)
  }
  for (const text of [framing, camera, action, transition, videoPrompt, imagePrompt ?? '', ...refs]) {
    if (!text.includes('@')) continue
    const tokens = extractReferences(text)
    if (tokens.length !== text.match(/@/g)?.length) invalid(shotId)
    for (const { token, written } of tokens) {
      if (written || !resolve(token)) invalid(shotId)
    }
  }
}

/** 按稳定镜号展示新增、删除和字段修改。 */
export interface ShotChange {
  readonly shotId: ShotId
  readonly before?: Shot
  readonly after?: Shot
}

function diff(before: readonly Shot[], after: readonly Shot[]): ShotChange[] {
  const original = new Map(before.map(shot => [shot.shotId, normalizeFirstFrame(shot)]))
  const changes: ShotChange[] = []
  for (const edited of after) {
    const shot = normalizeFirstFrame(edited)
    const previous = original.get(shot.shotId)
    original.delete(shot.shotId)
    if (!isDeepStrictEqual(previous, shot)) {
      changes.push({ shotId: shot.shotId, ...(previous && { before: previous }), after: shot })
    }
  }
  for (const shot of original.values()) changes.push({ shotId: shot.shotId, before: shot })
  return changes
}

/**
 * @param ref - 已鉴权的原片及其作用域。
 * @param version - 编辑所基于的 DOC 版本。
 * @param current - 已按时间排序的当前稿。
 * @param edits - 按顺序作用于同一副本的修改。
 * @param candidate - 本绑定成功运行的指定镜头。
 * @param resolve - 只解析本绑定作用域内的有效资产。
 * @returns 保存前差异和经 CHN 往返校验的全文。
 */
export function prepareSave(
  ref: Reference, version: number, current: readonly Shot[], edits: readonly ShotEdit[],
  candidate: (runId: RefRunId, shotId: ShotId) => Shot,
  resolve: (token: string) => boolean,
) {
  const shots = [...current]
  // 同一版本的预览和提交需分配相同镜号，才能按全文核对丢失响应的提交。
  function issue(index: number): ShotId {
    const key = JSON.stringify([ref.referenceId, version, index])
    return ShotIdSchema.parse('sh_' + createHash('sha256').update(key).digest('hex').slice(0, 8))
  }

  for (const [index, edit] of edits.entries()) {
    if (edit.kind === 'add' || edit.kind === 'adopt') {
      const shot = edit.kind === 'add' ? { ...edit.shot, shotId: issue(index) } : candidate(edit.runId, edit.shotId)
      validate(shot)
      if (shots.some(other => other.shotId === shot.shotId)) invalid(shot.shotId)
      const pos = shots.findIndex(other => other.startMs > shot.startMs)
      shots.splice(pos < 0 ? shots.length : pos, 0, shot)
      continue
    }

    const id = 'shotId' in edit ? edit.shotId : edit.left
    const pos = shots.findIndex(item => item.shotId === id)
    const left = shots[pos]
    if (!left) invalid(id)
    if (edit.kind === 'update') {
      const { shotId, startMs, endMs, frameMs, limitations } = left
      shots[pos] = { ...left, ...edit.fields, shotId, startMs, endMs, frameMs, limitations }
      continue
    }

    const split = edit.kind === 'split'
    const right = split ? left : shots[pos + 1]
    if (!right || (!split && (right.shotId !== edit.right || left.endMs !== right.startMs))) invalid(id)
    const frames = split ? left.frameMs : [...left.frameMs, ...right.frameMs]
    if (edit.kind === 'merge') {
      shots.splice(pos, 2, {
        ...left, endMs: right.endMs, frameMs: frames, transition: right.transition,
        refs: [...new Set([...left.refs, ...right.refs])],
        limitations: [...new Set([...left.limitations, ...right.limitations])],
      })
    } else {
      const cut = edit.atMs
      if (!Number.isSafeInteger(cut) || cut <= left.startMs || cut >= right.endMs) invalid(id)
      shots.splice(pos, split ? 1 : 2,
        { ...left, endMs: cut, frameMs: frames.filter(ms => ms < cut) },
        { ...right, shotId: split ? issue(index) : right.shotId, startMs: cut, frameMs: frames.filter(ms => ms >= cut) })
    }
  }

  checkTimeline(shots, ref.durationMs)
  const resolved = new Set<string>()
  for (const shot of shots) {
    validate(shot)
    validateRefs(shot, token => {
      if (resolved.has(token)) return true
      if (!resolve(token)) return false
      resolved.add(token)
      return true
    })
  }
  return { documentId: ref.documentId, version, changes: diff(current, shots), content: writeStoryboard(shots) }
}
