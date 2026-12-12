import { createContext, useContext } from 'react'
import { PlateElement, type PlateElementProps } from 'platejs/react'
import { cn } from '@mina/ui/lib/utils'

/**
 * 协议节点的外观。锚点、记录号、内联标记在文档里是语法，在这里是结构：
 * 编剧读到的是"人物 · 1"这样的卡片，而不是 `#char 1 [ch_lin]`。
 */

const kindLabels: Record<string, string> = {
  char: '人物',
  ep: '分集',
  seq: '序列',
  state: '状态',
  thread: '线索',
}

const headingSizes = ['text-2xl', 'text-xl', 'text-lg', 'text-base', 'text-sm', 'text-sm'] as const

/** 小节标题：锚点缩成一个安静的角标，改标题不会碰到它。 */
export function ScriptSectionElement(props: PlateElementProps) {
  const level = Math.min(Math.max(Number(props.element.level ?? 2), 1), 6)
  return (
    <PlateElement
      {...props}
      className={cn('group relative mb-3 mt-8 font-semibold text-foreground first:mt-0', headingSizes[level - 1])}
    >
      {props.children}
      <span
        className="absolute -top-5 left-0 select-none font-mono text-micro text-foreground-faint opacity-0 transition-opacity group-hover:opacity-100"
        contentEditable={false}
      >
        {String(props.element.sectionId ?? '')}
      </span>
    </PlateElement>
  )
}

/** 记录卡：人物、序列、分集在文档里是一段语法，在编辑器里是一张卡片。 */
export function ScriptRecordElement(props: PlateElementProps) {
  const kind = String(props.element.kind ?? 'seq')
  return (
    <PlateElement {...props} className="my-4 rounded-md border border-border bg-surface-container-lowest">
      <div
        className="flex select-none items-center gap-2 border-b border-border-subtle px-3 py-1.5"
        contentEditable={false}
      >
        <span className="rounded-full bg-muted px-2 py-0.5 text-micro text-muted-foreground">
          {kindLabels[kind] ?? kind}
        </span>
        <span className="font-mono text-micro tabular-nums text-foreground-quaternary">
          {String(props.element.no ?? '')}
        </span>
        {props.element.recordId ? (
          <span className="ml-auto font-mono text-micro text-foreground-faint">{String(props.element.recordId)}</span>
        ) : null}
      </div>
      <div className="px-3 py-2">{props.children}</div>
    </PlateElement>
  )
}

/** 元数据：`key: value` 行排成字段表，值仍然是可以直接编辑的文本。 */
export function ScriptMetaElement(props: PlateElementProps) {
  return (
    <PlateElement {...props} className="my-2 grid gap-1 rounded-sm bg-muted/60 px-3 py-2">
      {props.children}
    </PlateElement>
  )
}

export function ScriptMetaEntryElement(props: PlateElementProps) {
  return (
    <PlateElement {...props} className="grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-3 text-caption">
      <span className="select-none truncate text-micro text-muted-foreground" contentEditable={false}>
        {String(props.element.metaKey ?? '')}
      </span>
      <span>{props.children}</span>
    </PlateElement>
  )
}

/** 内联标记：光影、阶段这类锚点，在正文里是一枚不可编辑的小徽章。 */
export function ScriptMarkerElement(props: PlateElementProps) {
  return (
    <PlateElement {...props} className="mx-0.5 inline-flex align-baseline">
      <span
        className="select-none rounded-sm border border-border bg-muted px-1.5 py-0.5 font-mono text-micro text-muted-foreground"
        contentEditable={false}
      >
        {String(props.element.markerKey ?? '')}
        {props.element.markerValue ? ` · ${String(props.element.markerValue)}` : ''}
      </span>
      {props.children}
    </PlateElement>
  )
}

export const ScriptPlaceholderContext = createContext<string | undefined>(undefined)

export function ScriptParagraphElement(props: PlateElementProps) {
  const placeholder = useContext(ScriptPlaceholderContext)
  const empty = props.element.children.every((child) => 'text' in child && child.text === '')
  return <PlateElement {...props} className="relative min-h-7">
    {placeholder && empty && !props.element.listStyleType ? <span
      contentEditable={false} data-script-placeholder="true"
      className="pointer-events-none absolute left-0 top-0 select-none text-foreground-quaternary"
    >{placeholder}</span> : null}
    {props.children}
  </PlateElement>
}

export function ScriptHeadingElement(props: PlateElementProps) {
  const level = Number(String(props.element.type).slice(1)) || 2
  return <PlateElement {...props} as={(`h${level}`) as 'h2'}
    className={cn('mb-3 mt-6 font-semibold first:mt-0', headingSizes[level - 1])} />
}

export function ScriptQuoteElement(props: PlateElementProps) {
  return <PlateElement {...props} as="blockquote" className="my-3 border-l-2 border-border pl-4 text-foreground-secondary" />
}
