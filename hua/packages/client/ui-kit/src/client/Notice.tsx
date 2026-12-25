/** Message block inside a dialog or form. */
import type { ReactNode } from 'react'
import css from './kit.module.css'

/** Props for {@link Notice}. */
export interface NoticeProps {
  /** `error` is announced immediately; `info` politely. */
  readonly tone?: 'info' | 'error'
  /** Message text. */
  readonly children: ReactNode
  /** Optional button that resolves the message. */
  readonly action?: ReactNode
  /** `data-testid` of the block. */
  readonly testId?: string | undefined
}

/**
 * Render a message block.
 * @param props - Tone, message, and optional action.
 * @returns The message block.
 */
export function Notice({ tone = 'info', children, action, testId }: NoticeProps) {
  return (
    <div className={`${css.notice} ${tone === 'error' ? css.noticeError : ''}`} data-testid={testId} role={tone === 'error' ? 'alert' : 'status'}>
      <p className={css.noticeText}>{children}</p>
      {action}
    </div>
  )
}
