import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { readCanvasReadPresentation } from '../types.ts'

type Props = ToolCallViewProps & PropsLocale<'canvasTool'>

/** Render a recorded canvas_read summary without querying the Host. */
export function CanvasReadCard(props: Props): ReactNode {
  if (props.phase !== 'result') return <p>{props.t('card.readPending')}</p>
  const presentation = props.block.isError ? null : readCanvasReadPresentation(props.block.meta)
  if (presentation === null) {
    return <section style={{ overflowWrap: 'anywhere' }}>
      {props.block.isError && <strong>{props.t('card.failed')}</strong>}
      {props.block.content.map((block, index) => block.type === 'text' ? <p key={index}>{block.text}</p> : null)}
    </section>
  }
  return <section aria-label={props.t('card.read')} data-canvas-read-card style={{ overflowWrap: 'anywhere' }}>
    <strong>{props.t('card.read')}</strong>
    <p>{props.t('card.nodeCount')}: {presentation.totalNodes} ({props.t('card.shownCount').replace('{count}', String(presentation.returnedNodes))})</p>
    <ul>{presentation.nodes.map(node => <li key={node.id}>{node.title} · {node.type} · {node.id}</li>)}</ul>
    {presentation.nextOffset !== undefined && <p>{props.t('card.more')}</p>}
  </section>
}
