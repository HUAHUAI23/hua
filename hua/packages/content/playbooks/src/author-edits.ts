/** 再次写作时提供的当前稿、作者改动和以往要求。改动分段移植自 mina 的 `engine/author-edits.ts`，要求筛选移植自 `stepNoteHistory`。 */
import type { ChainRequest } from '@hua/chains'
import type { BasisRef } from '@hua/documents'
import type { Checkpoint, CheckpointId } from './types.ts'

export type Revision = NonNullable<NonNullable<ChainRequest<'screenplay'>['intent']['step']>['current']>

/** 当前稿之外需要跨轮次保留的修改信息。 */
export type CandidateNotes = Pick<Revision, 'authorEdits' | 'previousRequests'>

/** @param original - 链生成的待审正文。
 * @param text - 作者本轮实际提交的正文。
 * @param notes - 前轮请求中的手改和以往要求。
 * @param request - 生成待审稿时使用的要求。
 * @returns 仍在稿中的手改段落和截至上一轮的要求。
 */
export function reviseCandidate(original: string, text: string, notes?: CandidateNotes, request?: string): Revision {
  const authored = new Set(notes?.authorEdits.flatMap(lines))
  const before = new Set(lines(original))
  for (const line of lines(text)) if (!before.has(line)) authored.add(line)
  const previousRequests = [...notes?.previousRequests ?? []]
  if (request?.trim()) previousRequests.push(request.trim())
  return { text, authorEdits: authorPassages(text, authored), previousRequests }
}

function lines(text: string): string[] {
  return text.split('\n').map(line => line.trim()).filter(Boolean)
}

/** 从历史稿继续时跳到所选来源，不含已放弃的后续稿。重做之前的稿件不再参与。 */
function lineage(history: readonly Checkpoint[]): Checkpoint[] {
  const result: Checkpoint[] = []
  let index = history.length - 1
  for (let cp = history[index]; cp; cp = history[index]) {
    result.unshift(cp)
    if (cp.kind !== 'reopen') index--
    else if (cp.mode === 'redo') break
    else {
      const { sourceId } = cp
      index = history.findIndex(item => item.id === sourceId)
    }
  }
  return result
}

/** @param current - 当前稿正文。
 * @param authored - 作者历次手改写入的行，已去除首尾空白。
 * @returns 当前稿中仍保留的作者改动，连续的行合为一段。
 */
export function authorPassages(current: string, authored: ReadonlySet<string>): string[] {
  const passages: string[] = []
  let open: string[] = []
  const close = () => {
    const passage = open.join('\n').trim()
    if (passage) passages.push(passage)
    open = []
  }
  for (const line of current.split('\n')) {
    const text = line.trim()
    if (text ? authored.has(text) : open.length) open.push(line)
    else close()
  }
  close()
  return passages
}

/**
 * @param history - 同一位置的全部检查点。
 * @param read - 读取指定版本的正文。
 * @param requests - 已采纳运行的要求原文。
 * @param authorRequest - 本轮要求，重试同一要求时不重复列为以往要求。
 * @returns 首次写作或选择重做时为 undefined，按空白稿开始。
 */
export function currentRevision(
  history: readonly Checkpoint[], read: (ref: BasisRef) => string, requests: ReadonlyMap<CheckpointId, string>, authorRequest?: string,
): Revision | undefined {
  const last = history.at(-1)
  if (!last || (last.kind === 'reopen' && last.mode === 'redo')) return undefined
  const kept = lineage(history)
  const authored = new Set<string>()
  kept.forEach((cp, index) => {
    const before = kept[index - 1]
    if (cp.kind !== 'amend' || !before) return
    const prior = new Set(lines(read(before)))
    for (const line of lines(read(cp))) if (!prior.has(line)) authored.add(line)
  })
  const text = read(last)
  const present = authorRequest?.trim()
  const previousRequests = kept.flatMap(({ id }) => {
    const request = requests.get(id)?.trim()
    return request && request !== present ? [request] : []
  })
  return { text, authorEdits: authorPassages(text, authored), previousRequests }
}
