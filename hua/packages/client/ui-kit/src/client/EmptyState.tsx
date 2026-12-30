/** Placeholder shared by Hua pages for a content area that has nothing to list. */
import type { ReactNode } from 'react'
import css from './empty-state.module.css'

/** Props for {@link EmptyState}. */
export interface EmptyStateProps {
  /** Outline icon; the component sets its size and color. */
  readonly icon: ReactNode
  /** One sentence naming what will appear here. */
  readonly title: string
  /** One sentence telling how to add it. */
  readonly description: string
  /** Optional button that performs that step. */
  readonly action?: ReactNode
  /** Natural height, for a placeholder above other content. By default it fills the content area and sits above its center. */
  readonly inline?: boolean
  /** `data-testid` of the block. */
  readonly testId?: string | undefined
}

/**
 * Render an empty content area.
 * @param props - Icon, copy, optional action, and placement.
 * @returns A borderless placeholder.
 */
export function EmptyState({ icon, title, description, action, inline = false, testId }: EmptyStateProps) {
  return (
    <div className={inline ? `${css.state} ${css.inline}` : css.state} data-testid={testId}>
      <span aria-hidden="true" className={css.icon}>{icon}</span>
      <h2 className={css.title}>{title}</h2>
      <p className={css.description}>{description}</p>
      {action ? <div className={css.action}>{action}</div> : null}
    </div>
  )
}
