/** 更新建议按采用稿中的原始位置编号，只有 Host 能从原文与候选合成实际写入的内容。 */
import type { Chains, DocumentTarget } from '@hua/chains'
import type { Documents } from '@hua/documents'
import { PlaybookError } from './errors.ts'
import { mapRunError } from './step-request.ts'
import { draftChanges } from './revisions.ts'
import type { RunView } from './types.ts'

/**
 * @param target - 本轮冻结的原稿版本。
 * @param chainId - 与待审运行绑定的链。
 * @param documents - 已授权 DOC 读取入口。
 * @param chains - 已授权 CHN 查询入口。
 * @returns 原稿和按原文顺序排列的差异。超出局部对照上限时拒绝逐处操作。
 */
export function reviewDraft(target: DocumentTarget, chainId: RunView['chainRunId'], documents: Pick<Documents, 'read'>, chains: Pick<Chains, 'outcome'>) {
  try {
    const outcome = chainId && chains.outcome(chainId)
    if (target.kind !== 'save' || !outcome || outcome.status !== 'succeeded' || outcome.runId !== chainId
      || outcome.receipts.length || outcome.candidate.chain !== 'screenplay') throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT')
    const before = documents.read(target.documentId, { version: target.expectedVersion }).content
    const changes = draftChanges(before, outcome.candidate.content)
    if (!changes) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
    return { before, changes }
  } catch (cause) {
    throw mapRunError(cause)
  }
}

/**
 * @param review - 由 Host 从固定版本重新计算的差异。
 * @param accepted - 从 1 开始、严格递增的修改序号。
 * @returns 仅包含已接受修改的正文。不允许通过空选择写入空白或原稿。
 */
export function acceptDraft({ before, changes }: ReturnType<typeof reviewDraft>, accepted: readonly number[]): string {
  if (!Array.isArray(accepted) || !accepted.length) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  let content = ''
  let start = 0
  let previous = 0
  const indices: readonly number[] = accepted
  for (const index of indices) {
    const change = changes[index - 1]
    if (!Number.isSafeInteger(index) || index <= previous || !change) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
    content += before.slice(start, change.beforeStart) + change.afterText
    start = change.beforeStart + change.beforeText.length
    previous = index
  }
  content += before.slice(start)
  if (!content.trim() || content === before) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  return content
}
