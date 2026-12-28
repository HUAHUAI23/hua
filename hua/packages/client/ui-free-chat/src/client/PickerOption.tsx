/** Collection and preset options share the check column and accessible selection state. */
import type { ReactNode } from 'react'
import styles from './free-chat.module.css'

function CheckIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * Render one selectable row in a picker listbox.
 * @param props - Selection state, action and row content.
 * @returns A button with the current selection marked.
 */
export function PickerOption<T>({ selected, disabled, value, onPick, children }: {
  readonly selected: boolean
  readonly disabled: boolean
  readonly value: T
  readonly onPick: (value: T) => void | Promise<void>
  readonly children: ReactNode
}) {
  return (
    <button type="button" role="option" aria-selected={selected} className={styles.option} disabled={disabled} onClick={() => { void onPick(value) }}>
      <span className={styles.optionCheck}>{selected ? <CheckIcon /> : null}</span>
      <span className={styles.optionMain}>{children}</span>
    </button>
  )
}
