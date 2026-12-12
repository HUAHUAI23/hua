/** The in-house Markdown actions, shared by every document editing surface. */
import type { RefObject } from 'react'
import { Bold, Heading2, Italic, List, ListOrdered, Quote } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../app/i18n-provider'

export type MarkdownEditAction = 'bold' | 'bullet' | 'heading' | 'italic' | 'ordered' | 'quote'

export interface MarkdownEditResult {
  selectionEnd: number
  selectionStart: number
  value: string
}

const lineActions: Record<Exclude<MarkdownEditAction, 'bold' | 'italic'>, {
  matcher: RegExp
  prefix(index: number): string
}> = {
  bullet: { matcher: /^[-*+]\s+/, prefix: () => '- ' },
  heading: { matcher: /^#{1,6}\s+/, prefix: () => '## ' },
  ordered: { matcher: /^\d+\.\s+/, prefix: (index) => `${index + 1}. ` },
  quote: { matcher: /^>\s?/, prefix: () => '> ' },
}

/** 只转换当前小段 Markdown 源文，不接触剧本文档中的协议锚点。 */
export function applyMarkdownEdit(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  action: MarkdownEditAction,
): MarkdownEditResult {
  if (action === 'bold' || action === 'italic') {
    const token = action === 'bold' ? '**' : '*'
    const selected = value.slice(selectionStart, selectionEnd)
    const hasOuterTokens = value.slice(selectionStart - token.length, selectionStart) === token
      && value.slice(selectionEnd, selectionEnd + token.length) === token
    if (hasOuterTokens) {
      return {
        selectionEnd: selectionEnd - token.length,
        selectionStart: selectionStart - token.length,
        value: value.slice(0, selectionStart - token.length) + selected + value.slice(selectionEnd + token.length),
      }
    }
    return {
      selectionEnd: selected ? selectionEnd + token.length : selectionStart + token.length,
      selectionStart: selectionStart + token.length,
      value: value.slice(0, selectionStart) + token + selected + token + value.slice(selectionEnd),
    }
  }

  const config = lineActions[action]
  const lineStart = selectionStart === 0 ? 0 : value.lastIndexOf('\n', selectionStart - 1) + 1
  const nextLineBreak = value.indexOf('\n', selectionEnd)
  const lineEnd = nextLineBreak === -1 ? value.length : nextLineBreak
  const lines = value.slice(lineStart, lineEnd).split('\n')
  const populated = lines.filter((line) => line.trim())
  const remove = populated.length > 0 && populated.every((line) => config.matcher.test(line))
  let populatedIndex = 0
  const transformed = lines.map((line) => {
    if (!line.trim()) return line
    const next = remove ? line.replace(config.matcher, '') : `${config.prefix(populatedIndex)}${line}`
    populatedIndex += 1
    return next
  }).join('\n')
  return {
    selectionEnd: lineStart + transformed.length,
    selectionStart: lineStart,
    value: value.slice(0, lineStart) + transformed + value.slice(lineEnd),
  }
}

interface MarkdownToolbarProps {
  className?: string
  disabled?: boolean | undefined
  /** The textarea the actions read their value and selection from. */
  editorRef: RefObject<HTMLTextAreaElement | null>
  /** Commits the transformed source; the host decides where the caret lands. */
  onApply(result: MarkdownEditResult): void
}

/**
 * The transform is pure and the toolbar owns no state, so a host that already
 * owns its textarea — the studio script panel, with its outline rail and
 * selection conversation — gets the same six actions as the standalone editor.
 */
export function MarkdownToolbar({ className, disabled, editorRef, onApply }: MarkdownToolbarProps) {
  const m = useMessages()
  const actions = [
    { action: 'heading', icon: Heading2, label: m.script_workbench_markdown_heading() },
    { action: 'bold', icon: Bold, label: m.script_workbench_markdown_bold() },
    { action: 'italic', icon: Italic, label: m.script_workbench_markdown_italic() },
    { action: 'bullet', icon: List, label: m.script_workbench_markdown_bullet_list() },
    { action: 'ordered', icon: ListOrdered, label: m.script_workbench_markdown_numbered_list() },
    { action: 'quote', icon: Quote, label: m.script_workbench_markdown_quote() },
  ] as const

  const edit = (action: MarkdownEditAction) => {
    const editor = editorRef.current
    if (!editor) return
    onApply(applyMarkdownEdit(editor.value, editor.selectionStart, editor.selectionEnd, action))
  }

  return <div
    aria-label={m.script_workbench_markdown_toolbar()}
    className={cn('flex items-center gap-0.5', className)}
    role="toolbar"
  >
    {actions.map(({ action, icon: Icon, label }) => <Button
      aria-label={label}
      disabled={disabled}
      key={action}
      onClick={() => edit(action)}
      onMouseDown={(event) => event.preventDefault()}
      size="icon-sm"
      title={label}
      type="button"
      variant="ghost"
    ><Icon aria-hidden="true" /></Button>)}
  </div>
}
