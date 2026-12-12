import { memo, useEffect, useState } from 'react'
import { NodeResizer, type NodeProps } from '@xyflow/react'

import { useMessages } from '../../../../app/i18n-provider'
import { markCanvasNodeRender } from '../../diagnostics/canvas-render-counts'
import type { TextFlowNode, WorkflowFlowNodeData } from '../../domain/flow-types'
import { selectWorkflowCanvasNodes } from '../../store/canvas-selection-actions'
import { useCanvasStore } from '../../store/canvas-store'
import { useCanvasUiStore } from '../../store/canvas-ui-store'
import { DetachFromGroupToolbar } from './DetachFromGroupToolbar'

type TextNodeProps = NodeProps<TextFlowNode>

interface TextNodeViewProps {
  data: WorkflowFlowNodeData & { nodeType: 'text' }
  id: string
  parentId?: string | undefined
  selected?: boolean | undefined
}

const nodeHeaderClassName = 'mina-wc-node-header flex items-center justify-between px-1'
const nodeTitleClassName = 'truncate text-micro font-medium text-foreground-quaternary tracking-normal'
const nodeKindClassName = 'mina-wc-node-chrome mina-wc-node-kind rounded-sm bg-muted px-1.5 py-0.5 text-micro font-medium text-muted-foreground border border-border tracking-normal'
const textareaClassName = 'nodrag nopan nowheel m-0 h-full min-h-20 w-full resize-none overflow-auto rounded-md border border-border bg-surface-container p-2.5 text-sm leading-5 text-foreground-secondary outline-0 placeholder:text-foreground-quaternary transition-colors duration-200 hover:bg-accent focus:border-ring focus:bg-background focus:text-foreground'

const textNodeViewPropsEqual = (previous: TextNodeViewProps, next: TextNodeViewProps): boolean =>
  previous.id === next.id &&
  previous.parentId === next.parentId &&
  previous.selected === next.selected &&
  previous.data.nodeId === next.data.nodeId &&
  previous.data.nodeType === next.data.nodeType &&
  previous.data.textPreview === next.data.textPreview &&
  previous.data.title === next.data.title

const textNodeRenderSignature = (data: TextNodeViewProps['data']): string =>
  JSON.stringify({
    nodeId: data.nodeId,
    nodeType: data.nodeType,
    textPreview: data.textPreview,
    title: data.title,
  })

const TextNodeView = memo(function TextNodeView({ data, id, parentId, selected }: TextNodeViewProps) {
  const m = useMessages()
  const setNodeText = useCanvasStore((state) => state.setNodeText)
  const closeAddMenu = useCanvasUiStore((state) => state.closeAddMenu)
  const closeNodePanel = useCanvasUiStore((state) => state.closeNodePanel)
  markCanvasNodeRender(id, textNodeRenderSignature(data))
  const text = data.textPreview ?? ''
  const [draft, setDraft] = useState(text)

  useEffect(() => {
    setDraft(text)
  }, [id, text])

  const dynamicTextNodeClassName = [
    'mina-wc-node relative grid h-full min-h-32 min-w-56 origin-center grid-rows-[auto_minmax(0,1fr)] gap-2 overflow-visible rounded-md bg-card text-foreground border border-border p-3 transition-colors duration-200',
    selected ? 'border-foreground' : 'hover:border-input'
  ].join(' ')

  const resizerHandleClassName = 'mina-wc-node-resizer-handle mina-wc-text-node-resizer-handle'

  return (
    <>
      {parentId ? <DetachFromGroupToolbar nodeId={id} visible={selected} /> : null}
      <NodeResizer
        handleClassName={resizerHandleClassName}
        isVisible={Boolean(selected)}
        lineClassName="mina-wc-node-resizer-line"
        minHeight={128}
        minWidth={224}
      />
      <article className={dynamicTextNodeClassName} data-selected={selected ? 'true' : undefined}>
        <div className={nodeHeaderClassName}>
          <strong className={nodeTitleClassName}>{data.title}</strong>
          <span className={nodeKindClassName}>{m.workflow_canvas_text()}</span>
        </div>
        <textarea
          aria-label={m.workflow_canvas_text_node()}
          className={textareaClassName}
          data-mina-canvas-ignore="true"
          onChange={(event) => {
            const nextValue = event.target.value
            setDraft(nextValue)
            setNodeText(id, nextValue)
          }}
          onFocus={() => {
            closeAddMenu()
            closeNodePanel()
            selectWorkflowCanvasNodes([id])
          }}
          placeholder={m.workflow_canvas_empty_note()}
          rows={5}
          value={draft}
        />
      </article>
    </>
  )
}, textNodeViewPropsEqual)

export function TextNode({ data, id, parentId, selected }: TextNodeProps) {
  return <TextNodeView data={data} id={id} parentId={parentId} selected={selected} />
}
