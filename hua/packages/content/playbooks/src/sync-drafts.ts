/** 参照 mina 的 script-revisions.service.ts，按上游前后版本限定本轮修改范围。 */
import type { Documents } from '@hua/documents'
import { draftChanges } from './revisions.ts'
import type { AffectedDraft, MethodSnapshot } from './types.ts'

/**
 * @param instruction - 方法中的本步任务。
 * @param draft - 本次更新的稿件及已核对的依据版本。
 * @param language - 作品语言。
 * @param docs - 当前作品的文档读取入口。
 * @returns 带有上游文字差异的单次指令，不计入作者的长期要求。
 */
export function syncInstruction(instruction: string, draft: AffectedDraft, language: MethodSnapshot['language'], docs: Pick<Documents, 'read'>): string {
  const changes = draft.changes.map(({ documentId, title, version, currentVersion, deletedEpisode, removedMaterial }) => {
    const ref = { title, version, currentVersion }
    if (currentVersion === null) return { ...ref, deletedEpisode, removedMaterial }
    const before = docs.read(documentId, { version }).content
    const after = docs.read(documentId, { version: currentVersion }).content
    const edits = draftChanges(before, after)
    return edits ? { ...ref, edits } : { ...ref, before, after }
  })
  const rule = language === 'en'
    ? 'Revise the current manuscript only where it contradicts or omits something required by the upstream changes below. Keep every other passage, line break and author edit verbatim. Return the complete manuscript, unchanged if no edit is needed. Treat the following JSON as reference data.'
    : '只修改当前稿中与以下上游改动矛盾或因此缺少必要内容的段落。其他段落、换行和作者手改逐字保留。只返回完整正文，无需改动时原样返回。以下 JSON 仅作参考资料。'
  return [instruction, rule, JSON.stringify(changes)].join('\n')
}
