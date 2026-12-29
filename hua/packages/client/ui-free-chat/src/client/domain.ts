/** 菜单选中的模板是填空时的快照，助手后续的修改从下次选择起生效。 */
import type { InputTriggerCandidate, InputTriggerSource, TokenSpan } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { PromptPreset } from '@hua/prompt-presets/types'

export type StartTemplate = (item: PromptPreset, span: TokenSpan) => boolean

/** 通过候选对象区分同名模板，不把内部标识显示成命令。 */
export function templateSource(
  list: () => Promise<readonly PromptPreset[]>,
  section: () => string,
  editors: ReadonlyMap<string, StartTemplate>,
): InputTriggerSource {
  const snapshots = new WeakMap<InputTriggerCandidate, PromptPreset>()
  return {
    name: 'huaTemplates',
    trigger: '/',
    order: 3,
    async candidates(_session, { query, signal }) {
      const items = await list()
      if (signal.aborted) return []
      const needle = query.trim().toLowerCase()
      return items.filter(item => [item.name, item.category, item.template].some(value => value.toLowerCase().includes(needle)))
        .map(item => {
          const preview = item.template.replace(/\{\{([^{}]+)\}\}/gu, '$1').replace(/\s+/gu, ' ').slice(0, 80)
          const row = { name: item.name, section: section(), description: item.category + ' · ' + preview }
          snapshots.set(row, item)
          return row
        })
    },
    onPick({ session, span, candidate }) {
      const item = snapshots.get(candidate)
      if (!item) return undefined
      if (!item.variables.length) return { text: item.template }
      return editors.get(session.sessionId)?.(item, span) ? 'handled' : undefined
    },
  }
}

/** 只展开一遍，保留值中的大括号和美元符号，按 Host 的上限限制重复填空。 */
export function fillTemplate(template: string, values: ReadonlyMap<string, string>): string | undefined {
  const encoder = new TextEncoder()
  let bytes = 0
  const text = template.replace(/\{\{([^{}]+)\}\}/gu, (_token, key: string) => {
    const value = values.get(key.trim()) ?? ''
    if (bytes <= 65536) bytes += encoder.encode(value).length
    return bytes <= 65536 ? value : ''
  })
  return bytes <= 65536 && encoder.encode(text).length <= 65536 ? text : undefined
}
