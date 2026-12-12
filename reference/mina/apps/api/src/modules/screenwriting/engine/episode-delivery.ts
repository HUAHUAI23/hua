import type { ScriptCurrentSectionContext, ScriptStepContextPacket } from '../capability/context-assembler'

/** One episode's references: the ones its batch chose for it (`forEpisodes`,
 * set when references were resolved per episode), without that routing tag.
 * No manuscript is shortened or summarized. */
export function episodeReferences(references: ScriptCurrentSectionContext[] | undefined, episode: number | undefined): ScriptCurrentSectionContext[] | undefined {
  if (!references) return undefined
  return references.filter(reference => episode === undefined || !reference.forEpisodes || reference.forEpisodes.includes(episode))
    .map(({ forEpisodes: _forEpisodes, ...reference }) => reference)
}

/** Same-stage drafts of earlier episodes in a batch, written in this step just before this one. */
export interface ScriptSiblingDraft { episodeNumber: number; content: string }

/**
 * How one episode is delivered: only this episode, revised in place when it
 * already has text. Every step revises its own current text the same way the
 * last one does, so a request about one passage never rewrites the author's
 * other changes.
 */
export function episodeDeliveryContext(packet: ScriptStepContextPacket, episode: number | undefined,
  references: ScriptCurrentSectionContext[] | undefined, final: boolean, siblings: readonly ScriptSiblingDraft[] = []) {
  if (!episode) return {}
  const current = packet.volatile.currentSections?.find(section => section.episodeNumber === episode && section.content.trim())
  const base = current ?? (final ? references?.filter(reference => reference.episodeNumber === episode
    && reference.source?.stage === packet.volatile.execution.stage && reference.docType === 'step_result')
    .sort((a, b) => (b.source?.step ?? 0) - (a.source?.step ?? 0))[0] : undefined)
  const keep = '保留其有效情节、对白和作者的修改，其他方案只用于核对。不要把它重新概括成短稿或重复拼接环境、动作；只有作者要求或修正明确矛盾时才改变内容。'
  return {
    cursor: { from: episode, to: episode, ...(packet.volatile.cursor?.totalEpisodes ? { totalEpisodes: packet.volatile.cursor.totalEpisodes } : {}) },
    delivery: {
      episodeNumber: episode,
      instruction: `本次只交付第 ${episode} 集。参考中的其他集、批次要求和多集示例不是本次输出范围。前集已采用的稿件记录已发生的事件、人物状态与道具去向，请保持承接，不重演已发生的事件；规划材料不等于已经发生的事实。${
        siblings.length ? '同批前集草稿（siblingDrafts）是本步刚写出的相邻集，只用于承接。' : ''}${
        references?.some(reference => (reference.episodeNumber ?? 0) > episode) ? '后续集的材料只用于铺垫与衔接，不提前写出后续集的事件。' : ''}`,
      ...(base ? { baseDocumentId: base.documentId,
        refinement: current
          ? `本步当前稿件（currentSections）已包含作者的选择与修改：在它上面修改，优先保留已做出的修改（尤其是 authorEdits 列出的段落），只改本次意见指向之处，不退回较早步骤的稿件。${final ? keep : ''}`
          : `本集最近一步已采用的稿件是底稿（baseDocumentId）。封装时${keep}` } : {}),
    },
  }
}

const episodeNumber = (value: string): number => {
  if (/^\d+$/.test(value)) return Number(value)
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  let total = 0, digit = 0
  for (const char of value) {
    const unit = ({ 十: 10, 百: 100, 千: 1000 } as Record<string, number>)[char]
    if (unit) { total += (digit || 1) * unit; digit = 0 } else digit = digits[char] ?? 0
  }
  return total + digit
}

/** Check explicit episode ownership headings, not prose mentions of past or
 * future events. No required literary template and no automatic paid retry. */
export function assertSingleEpisodeOutput(content: string, expected: number | undefined) {
  if (!expected) return
  const delivered = new Set<number>()
  let fenced = false
  for (const raw of content.split('\n')) {
    if (/^\s*```/.test(raw)) { fenced = !fenced; continue }
    if (fenced || /^\s*>/.test(raw)) continue
    const line = raw.trim().replace(/^#{1,6}\s*/, '').replace(/^\*\*|\*\*$/g, '').trim()
    const heading = line.match(/^第\s*([\d零〇一二两三四五六七八九十百千]+)\s*集(?:\s*$|\s*[:：·【（(]|\s*(?:细纲|分集细纲|正文|剧本|场景))/)
      ?? line.match(/^Episode\s+(\d+)(?:\s*$|\s*[:：.\-])/i)
    if (heading) delivered.add(episodeNumber(heading[1]!))
  }
  const other = [...delivered].filter(episode => episode !== expected)
  if (other.length) throw new Error(`SCRIPT_EPISODE_OUTPUT_MISMATCH:expected=${expected}:received=${[...delivered].join(',')}`)
}
