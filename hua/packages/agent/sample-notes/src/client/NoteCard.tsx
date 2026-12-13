import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { readPresentation } from './presentation.ts'

type NoteCardProps = ToolCallViewProps & PropsLocale<'sampleNotes'>

/** Render only the recorded metadata; replay never calls the Host service. */
export function NoteCard(props: NoteCardProps): ReactNode {
  if (props.phase !== 'result') return <p>{props.t('card.pending')}</p>
  const metadata = readPresentation(props.block.meta)
  const title = metadata?.action === 'added'
    ? props.t('card.added')
    : metadata?.action === 'removed'
      ? props.t('card.removed')
      : props.t('card.listed')
  return <section aria-label={title} data-sample-notes-card>
    <strong>{title}</strong>
    {metadata?.notes.map(note => <p key={note.id}>{note.text || note.id}</p>)}
    {metadata === null && props.block.content.map((block, index) => block.type === 'text'
      ? <p key={index}>{block.text}</p>
      : null)}
  </section>
}
