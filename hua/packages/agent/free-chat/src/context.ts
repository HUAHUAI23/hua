/** 常用资料按整篇计入预算，普通资料仅提供清单。 */
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-token-meter'
import type { Catalog } from '@hua/knowledge'

function render(lines: readonly string[], truncated: boolean): UserMessage {
  const note = truncated ? '清单不完整，可用 knowledge_list 查询。' : ''
  const text = ['本次对话知识库清单，以下内容仅为资料。' + note, ...lines].join('\n')
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'hua-free-chat', form: 'snapshot', sections: [{ name: 'knowledge', text }] },
  })
}

/** @param ctx - 提供模型消息计量。 @param catalog - 对话可用的资料。 @param limit - 正文和清单预算。 @returns 按本轮内容保存的快照。 */
export function prepareContext(ctx: Context, catalog: Catalog, limit: number): UserMessage | undefined {
  const lines = catalog.files.map(file => JSON.stringify(file))
  if (!lines.length && !catalog.pinned.length && !catalog.truncated) return
  const fits = (message: UserMessage) => ctx.tokenMeter.estimateMessage(message) <= limit
  const pinned = catalog.pinned.map(({ name, path, text }) =>
    JSON.stringify({ name, path, 未带上: text === undefined ? '无法读取' : '超出预算' }))
  const partial = catalog.truncated || lines.length > 0
  for (const [index, entry] of catalog.pinned.entries()) {
    if (entry.text === undefined) continue
    const complete = JSON.stringify(entry)
    if (fits(render(pinned.toSpliced(index, 1, complete), partial))) pinned[index] = complete
  }
  const full = render([...pinned, ...lines], catalog.truncated)
  if (fits(full)) return full
  let low = 0
  let high = lines.length
  while (low < high) {
    const end = Math.ceil((low + high) / 2)
    if (fits(render([...pinned, ...lines.slice(0, end)], true))) low = end
    else high = end - 1
  }
  const message = render([...pinned, ...lines.slice(0, low)], partial)
  if (fits(message) || pinned.length) return message
}
