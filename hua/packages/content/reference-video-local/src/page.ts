/** 分镜正文和候选独立翻页。读取正文不依赖本机候选是否完好。 */
import { observations } from './brief.ts'
import { readStoryboard } from './storyboard.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { JobId } from '@deepseek-ai/dsh-jobs'
import type { SqliteSession } from '@hua/db'
import {
  HUA_REF_ERROR_CODES, ReferenceVideoError, ShotSchema,
  type RefCursor, type RefPage, type Reference, type RefRun, type RefRunId, type Shot, type ShotQuery,
} from '@hua/reference-video'
import { z } from 'zod'
import type { LocalReference } from './storage.ts'

const candidate = z.strictObject({
  version: z.literal(1), overview: observations.optional(), shots: ShotSchema.array(), limitations: z.array(z.string()),
})
const errors = z.enum(HUA_REF_ERROR_CODES)

function decodeCandidate(content: string | null): Shot[] {
  if (content === null) return []
  try {
    const data: unknown = JSON.parse(content)
    return candidate.parse(data).shots
  } catch (cause) {
    throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED', { cause })
  }
}

/**
 * @param shots - 依时间排列的完整镜头集。
 * @param duration - 原片时长（毫秒）。
 */
export function checkTimeline(shots: readonly Shot[], duration: number): void {
  const ids = new Set<string>()
  let end = 0
  for (const { shotId, startMs, endMs } of shots) {
    if (ids.has(shotId) || startMs < end || endMs > duration) {
      throw new ReferenceVideoError('HUA_REF_INVALID_SHOT', { shotId })
    }
    ids.add(shotId)
    end = endMs
  }
}

export function selectRun(db: SqliteSession, ref: Reference, id?: RefRunId) {
  const fields = 'id,job_id,seq,state,done,total,error_code'
  const row = id === undefined
    ? db.get(`SELECT ${fields} FROM reference_runs WHERE reference_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1`, [ref.referenceId])
    : db.get(`SELECT ${fields},candidate_json FROM reference_runs WHERE reference_id=? AND id=?`, [ref.referenceId, id])
  if (id !== undefined && !row) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
  if (!row || row.job_id === null) {
    // 入队尚未取得 job ID 时，DOC 仍可读，指定运行须稍后再试。
    if (id !== undefined) throw new ReferenceVideoError('HUA_REF_BUSY')
    return
  }
  const run: RefRun = {
    scope: ref.scope, referenceId: ref.referenceId, runId: row.id as RefRunId,
    jobId: JobId(row.job_id as string), state: row.state as RefRun['state'],
    seq: row.seq as number, done: row.done as number, total: row.total as number,
    ...(row.error_code === null ? {} : { errorCode: errors.parse(row.error_code) }),
  }
  return { run, content: row.candidate_json as string | null }
}

function slice(shots: readonly Shot[], query: ShotQuery, source: readonly (string | number)[]) {
  if (query.shotId !== undefined) {
    const shot = shots.find(item => item.shotId === query.shotId)
    if (!shot) throw new ReferenceVideoError('HUA_REF_INVALID_SHOT', { shotId: query.shotId })
    return { shots: [shot] }
  }
  const { cursor, limit } = query
  const prefix = JSON.stringify(source) + '.'
  const token = (offset: number) => brandString<RefCursor>(prefix + String(offset))
  let start = 0
  if (cursor !== undefined) {
    start = Number(cursor.slice(prefix.length))
    if (!Number.isSafeInteger(start) || start <= 0 || start >= shots.length || cursor !== token(start)) {
      throw new ReferenceVideoError('HUA_REF_INVALID_RANGE')
    }
  }
  if (!Number.isSafeInteger(limit) || limit < 1) throw new ReferenceVideoError('HUA_REF_INVALID_RANGE')
  const end = start + limit
  return { shots: shots.slice(start, end), ...(end < shots.length ? { nextCursor: token(end) } : {}) }
}

/** @returns 仅保留此存储实例最近一次正文解析结果的分页读取器。 */
export function createPageReader() {
  type Draft = { version: number; content: string }
  let cached: (Draft & { documentId: Reference['documentId']; shots: Shot[] }) | undefined

  function draft({ documentId }: Reference, { version, content }: Draft) {
    if (cached?.documentId !== documentId || cached.version !== version || cached.content !== content) {
      cached = { documentId, version, content, shots: readStoryboard(content) }
    }
    return cached.shots
  }

  /**
   * @param db - 当前读取使用的数据库会话。
   * @param reference - 已校验权限的有效绑定。
   * @param doc - 同域分镜当前版本。
   * @param query - 已存分镜或指定运行的定位条件。
   * @returns 当前稿版本、运行摘要和指定页。
   */
  return function readPage(db: SqliteSession, reference: LocalReference, doc: Draft, query: ShotQuery): RefPage & { reference: LocalReference } {
    const selected = selectRun(db, reference, query.runId)
    const fromRun = query.runId !== undefined
    const shots = fromRun ? decodeCandidate(selected?.content ?? null) : draft(reference, doc)
    checkTimeline(shots, reference.durationMs)
    const source = fromRun && selected
      ? [reference.referenceId, 'run', selected.run.runId, selected.run.seq]
      : [reference.referenceId, 'doc', doc.version]
    const page = slice(shots, query, source)
    return {
      reference, version: doc.version, ...(selected && { run: selected.run }),
      ...(fromRun ? page : structuredClone(page)),
    }
  }
}
