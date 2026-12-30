/** 制作会话尚未打开时，失败或取消只撤销本次交接新增的工作区引用。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { uuidv7 } from '@hua/ids'
import type { CollectionId, KnowledgeHandoffId } from '@hua/knowledge/types'

/** 撤销结果未知时，保留需要作者核对的库名。 */
export class UnconfirmedReferences extends Error {
  constructor(readonly libraries: readonly string[], cause: unknown) {
    super('Could not confirm workspace library references', { cause })
  }
}

interface LibraryTransfer {
  readonly names: ReadonlyMap<CollectionId, string>
  change(id: KnowledgeHandoffId, libraries: readonly CollectionId[], action: 'add' | 'undo'): Promise<readonly CollectionId[]>
}

/**
 * @param transfer - 已排除目标工作区原有引用的待交接库。
 * @param signal - 交接弹窗关闭时取消。
 * @param finish - 同步插入定稿并打开会话，未完成时抛错。
 * @returns 成功时保留引用，失败时等待撤销完成后再报告。
 */
export async function completeHandoff(transfer: LibraryTransfer, signal: AbortSignal, finish: () => void): Promise<void> {
  signal.throwIfAborted()
  const id = brandString<KnowledgeHandoffId>(uuidv7())
  // 写入回执丢失时，按交接标识撤销所有可能写入的项。
  let pending: readonly CollectionId[] = [...transfer.names.keys()]
  try {
    if (pending.length) pending = await transfer.change(id, pending, 'add')
    signal.throwIfAborted()
    finish()
  } catch (cause) {
    if (pending.length) {
      try {
        await transfer.change(id, pending, 'undo')
      } catch (error) {
        throw new UnconfirmedReferences(pending.map(key => transfer.names.get(key) ?? key), new AggregateError([cause, error]))
      }
    }
    throw cause
  }
}
