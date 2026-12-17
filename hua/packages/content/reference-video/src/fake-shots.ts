/** 内存夹具用 DOC 的空正文或镜头 JSON 数组模拟一次无损读写。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ShotId } from '@hua/contracts'
import { uuidv7 } from '@hua/ids'
import { ReferenceVideoError, type RefCursor, type RefPage, type RefRunId } from './contract.ts'
import { ShotSchema, type Shot, type ShotEdit, type ShotQuery } from './shots.ts'

function invalid(shotId: ShotId): never {
  throw new ReferenceVideoError('HUA_REF_INVALID_SHOT', { shotId })
}

function newShotId(): ShotId {
  return brandString<ShotId>('sh_' + uuidv7().slice(-8))
}

/**
 * @param content - fake 写入的 DOC 全文。
 * @returns 逐镜验证后的数组。未知格式不可覆盖。
 */
export function readShots(content: string): Shot[] {
  if (!content) return []
  let value: unknown
  try {
    value = JSON.parse(content)
  } catch (cause) {
    throw new ReferenceVideoError('HUA_REF_INVALID_SHOT', { cause })
  }
  const result = ShotSchema.array().safeParse(value)
  if (!result.success) throw new ReferenceVideoError('HUA_REF_INVALID_SHOT', { cause: result.error })
  return result.data
}

/**
 * @param shots - 按原片时间顺序排列的镜头。
 * @param durationMs - 当前绑定的原片时长。
 */
export function validateShots(shots: readonly Shot[], durationMs: number): void {
  const seen = new Set<ShotId>()
  let endMs = 0
  for (const shot of shots) {
    if (seen.has(shot.shotId) || shot.startMs < endMs || shot.endMs > durationMs || !ShotSchema.safeParse(shot).success) {
      invalid(shot.shotId)
    }
    seen.add(shot.shotId)
    endMs = shot.endMs
  }
}

function divide(left: Shot, right: Shot, atMs: number): [Shot, Shot] {
  if (!Number.isSafeInteger(atMs) || atMs <= left.startMs || atMs >= right.endMs) invalid(left.shotId)
  const frames = left === right ? left.frameMs : [...left.frameMs, ...right.frameMs]
  return [
    { ...left, endMs: atMs, frameMs: frames.filter(ms => ms < atMs) },
    { ...right, shotId: left === right ? newShotId() : right.shotId, startMs: atMs, frameMs: frames.filter(ms => ms >= atMs) },
  ]
}

/**
 * @param current - 当前版本的分镜。
 * @param edits - 按顺序执行的编辑。
 * @param candidate - 从本绑定成功运行取一镜。
 * @returns 待整批校验的副本。
 */
export function editShots(current: readonly Shot[], edits: readonly ShotEdit[], candidate: (runId: RefRunId, id: ShotId) => Shot): Shot[] {
  const shots = [...current]
  for (const edit of edits) {
    if (edit.kind === 'add' || edit.kind === 'adopt') {
      const shot = edit.kind === 'add' ? { ...edit.shot, shotId: newShotId() } : candidate(edit.runId, edit.shotId)
      const pos = shots.findIndex(other => other.startMs > shot.startMs)
      shots.splice(pos < 0 ? shots.length : pos, 0, shot)
      continue
    }

    const id = 'shotId' in edit ? edit.shotId : edit.left
    const index = shots.findIndex(shot => shot.shotId === id)
    const left = shots[index]
    if (!left) invalid(id)
    if (edit.kind === 'update') {
      shots[index] = { ...left, ...edit.fields }
    } else if (edit.kind === 'split') {
      shots.splice(index, 1, ...divide(left, left, edit.atMs))
    } else {
      const right = shots[index + 1]
      if (right?.shotId !== edit.right || left.endMs !== right.startMs) invalid(edit.right)
      if (edit.kind === 'boundary') {
        shots.splice(index, 2, ...divide(left, right, edit.atMs))
      } else {
        shots.splice(index, 2, {
          ...left, endMs: right.endMs, frameMs: [...left.frameMs, ...right.frameMs],
          refs: [...new Set([...left.refs, ...right.refs])],
          limitations: [...new Set([...left.limitations, ...right.limitations])],
          transition: right.transition,
        })
      }
    }
  }
  return shots
}

/**
 * @param shots - 文档或候选快照。
 * @param query - 镜号或翻页参数。
 * @param page - 已核对权限的绑定、文档版本及运行摘要。
 * @returns 只适用于本数据源和版本的页面。
 */
export function readPage(shots: readonly Shot[], query: ShotQuery, page: Omit<RefPage, 'shots' | 'nextCursor'>): RefPage {
  if (query.shotId !== undefined) {
    const shot = shots.find(item => item.shotId === query.shotId)
    if (!shot) invalid(query.shotId)
    return { ...page, shots: [shot] }
  }

  const { cursor, limit } = query
  const source = query.runId ? [query.runId, page.run?.seq] : ['doc', page.version]
  const token = (index: number) => brandString<RefCursor>(JSON.stringify([page.reference.referenceId, ...source, shots[index]?.shotId]))
  const start = cursor === undefined ? 0 : shots.findIndex((_, index) => token(index) === cursor)
  if (start < 0 || !Number.isSafeInteger(limit) || limit < 1) throw new ReferenceVideoError('HUA_REF_INVALID_RANGE')
  const end = start + limit
  return { ...page, shots: shots.slice(start, end), ...(end < shots.length ? { nextCursor: token(end) } : {}) }
}
