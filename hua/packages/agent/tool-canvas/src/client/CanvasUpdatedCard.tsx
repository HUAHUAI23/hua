import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { readCanvasUpdateNodePresentation } from '../types.ts'

type Props = ToolCallViewProps & PropsLocale<'canvasTool'>

/** Render a recorded canvas_update_node result without querying the current canvas. */
export function CanvasUpdatedCard(props: Props): ReactNode {
  if (props.phase !== 'result') return <p>{props.t('card.updatePending')}</p>
  const presentation = props.block.isError ? null : readCanvasUpdateNodePresentation(props.block.meta)
  if (presentation === null) {
    return <section style={{ overflowWrap: 'anywhere' }}>
      {props.block.isError && <strong>{props.t('card.failed')}</strong>}
      {props.block.content.map((block, index) => block.type === 'text' ? <p key={index}>{block.text}</p> : null)}
    </section>
  }
  return <section aria-label={props.t('card.updated')} data-canvas-updated-card style={{ overflowWrap: 'anywhere' }}>
    <strong>{props.t('card.updated')}</strong>
    <p>{presentation.nodeId}</p>
    <p>{presentation.fields.join(', ')}</p>
  </section>
}
