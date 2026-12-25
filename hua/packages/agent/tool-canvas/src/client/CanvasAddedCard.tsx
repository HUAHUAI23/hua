import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { NodeType } from '@hua/contracts'
import { readCanvasNodesAddedPresentation } from '../types.ts'

type Props = ToolCallViewProps & PropsLocale<'canvasTool'>

const nodeTypeLabelKey = {
  text: 'card.text',
  image_generation: 'card.image',
  video_generation: 'card.video',
  local_upload: 'card.upload',
  document_ref: 'card.documentRef',
  flow_group: 'card.flowGroup',
  node_group: 'card.nodeGroup',
} as const satisfies Record<NodeType, Parameters<Props['t']>[0]>

/** Render the recorded result metadata without querying the current canvas. */
export function CanvasAddedCard(props: Props): ReactNode {
  if (props.phase !== 'result') return <p>{props.t('card.pending')}</p>
  const presentation = props.block.isError ? null : readCanvasNodesAddedPresentation(props.block.meta)
  if (presentation === null) {
    return <section style={{ overflowWrap: 'anywhere' }}>
      {props.block.isError && <strong>{props.t('card.failed')}</strong>}
      {props.block.content.map((block, index) => block.type === 'text' ? <p key={index}>{block.text}</p> : null)}
    </section>
  }
  return <section aria-label={props.t('card.added')} data-canvas-added-card style={{ overflowWrap: 'anywhere' }}>
    <strong>{props.t('card.added')}</strong>
    <p>{props.t('card.nodeCount')}: {presentation.nodes.length}</p>
    <ul>{presentation.nodes.map(node => <li key={node.id}>
      <span>{node.title}</span>
      <div><small>{props.t(nodeTypeLabelKey[node.type])} · {node.id}</small></div>
      <p>{node.summary}</p>
    </li>)}</ul>
  </section>
}
