/** Collapsible advanced settings and the step indicator. */
import { useId, useState, type ReactNode } from 'react'
import { IconCheckOutlineRegular, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { KitTranslate } from './copy.ts'
import css from './kit.module.css'

/** Props for {@link AdvancedSettings}. */
export interface AdvancedSettingsProps {
  /** Whether the section starts open. */
  readonly defaultOpen?: boolean
  /** Whether a value inside differs from its default; a closed section then says so. */
  readonly customized?: boolean
  /** Whether a field inside has an error; the section then opens so the field can receive focus, and stays open once the error clears. */
  readonly invalid?: boolean
  readonly children: ReactNode
  /** Translator covering the kit entries. */
  readonly t: KitTranslate
}

/**
 * Render rarely needed fields behind a toggle. Closing keeps the fields mounted with their input.
 * @param props - Initial state, summary flags, and the fields.
 * @returns The collapsible section.
 */
export function AdvancedSettings({ defaultOpen = false, customized = false, invalid = false, children, t }: AdvancedSettingsProps) {
  const [open, setOpen] = useState(defaultOpen)
  // Typing usually clears the error; the section must not close around the focused field.
  if (invalid && !open) setOpen(true)
  const contentId = useId()
  return (
    <div className={css.advanced}>
      <button aria-controls={contentId} aria-expanded={open} className={css.advancedToggle} onClick={() => { setOpen(!open) }} type="button">
        {t('kitAdvanced')}
        {customized && !open ? <span className={css.badge}>{t('kitCustomized')}</span> : null}
        <IconChevronDownOutlineRegular aria-hidden="true" className={css.chevron} size={16} />
      </button>
      <div className={css.advancedContent} hidden={!open} id={contentId}>{children}</div>
    </div>
  )
}

/** Props for {@link Steps}. */
export interface StepsProps {
  /** Step names in order. */
  readonly labels: readonly string[]
  /** Zero-based index of the current step. */
  readonly current: number
  /** Translator covering the kit entries. */
  readonly t: KitTranslate
}

/**
 * Show progress through a multi-step dialog. Pass it as the dialog's `banner`.
 * @param props - Step names and position.
 * @returns The step list.
 */
export function Steps({ labels, current, t }: StepsProps) {
  return (
    <ol className={css.steps}>
      {labels.map((label, index) => (
        <li aria-current={index === current ? 'step' : undefined} className={css.step} data-done={index < current || undefined} key={label}>
          {index < current
            ? <span aria-label={t('kitStepDone')} className={css.stepMark} role="img"><IconCheckOutlineRegular aria-hidden="true" size={13} /></span>
            : <span className={css.stepMark}>{index + 1}</span>}
          {label}
        </li>
      ))}
    </ol>
  )
}
