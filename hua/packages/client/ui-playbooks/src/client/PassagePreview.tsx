/** 用稿件自己的 Markdown 解析器还原建议前后的正文和行内格式。 */
import type { ReactNode } from 'react'
import { freeMarkdownToPlate, scriptMarkdownToPlate, type plateToScriptMarkdown } from '@hua/ui-documents/client'
import type { DraftChange } from '@hua/playbooks/types'
import styles from './workspace.module.css'

interface Props {
  source: string
  start: number
  free: boolean
  changes: readonly DraftChange[]
  replacements: readonly ReactNode[]
  tools: ReactNode
}

/** @param props - 每一处原文对应一枚占位符；控件始终在最后一处变化所在段落之后。
 * @returns 不改动编辑器内容的只读预览。
 */
export function PassagePreview({ source, start, free, changes, replacements, tools }: Props) {
  let marker = '\uE000'
  while (source.includes(marker)) marker += '\uE001'
  let cursor = 0
  const pieces: string[] = []
  for (const change of changes) {
    const offset = start + change.beforeStart
    pieces.push(source.slice(cursor, offset), marker)
    cursor = offset + change.beforeText.length
  }
  pieces.push(source.slice(cursor))
  const preview = pieces.join('')
  const value = free ? freeMarkdownToPlate(preview) : scriptMarkdownToPlate(preview)
  let index = 0
  let placed = false
  function render(nodes: Parameters<typeof plateToScriptMarkdown>[0]): ReactNode {
    return nodes.map((node, key) => {
      if ('children' in node && Array.isArray(node.children)) {
        const content = render(node.children)
        const end = !placed && index === changes.length
        if (end) placed = true
        return <div key={key} className={styles.previewLine}>{content}{end && tools}</div>
      }
      if (typeof node.text !== 'string') return null
      let text: ReactNode = node.text.split(marker).map((part, i) =>
        <span key={i}>{i > 0 ? replacements[index++] : null}{part}</span>)
      if (node.bold === true) text = <strong>{text}</strong>
      if (node.italic === true) text = <em>{text}</em>
      if (node.code === true) text = <code>{text}</code>
      return <span key={key}>{text}</span>
    })
  }
  const rendered = render(value)
  // 协议块的元数据可能吃掉占位符，此时显示原始 Markdown，仍逐处明确展示替换范围。
  return <div className={styles.inlineReview}>
    {index === changes.length ? rendered : <>
      {preview.split(marker).map((part, i) => <span key={i}>{i > 0 ? replacements[i - 1] : null}{part}</span>)}
      {tools}
    </>}
  </div>
}
