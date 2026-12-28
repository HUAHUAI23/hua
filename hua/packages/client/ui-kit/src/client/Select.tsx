/** Dropdown and radio cards: the two ways to choose one value. */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { focusWithoutRing, IconCheckOutlineRegular, IconChevronDownOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { joinClasses } from './Button.tsx'
import { useField } from './Field.tsx'
import css from './kit.module.css'

/** One choice of a {@link Select} or {@link RadioCards}. */
export interface ChoiceOption<Value extends string> {
  readonly value: Value
  readonly label: string
  readonly disabled?: boolean
}

/** Props for {@link Select}. */
export interface SelectProps<Value extends string> {
  /** Chosen value; a value missing from `options` shows the placeholder. */
  readonly value: Value
  readonly options: readonly ChoiceOption<Value>[]
  readonly onChange: (value: Value) => void
  /** Text shown while no option is chosen. */
  readonly placeholder?: string
  readonly disabled?: boolean
  /** Accessible name when the select is not inside a `Field`. */
  readonly 'aria-label'?: string
  readonly className?: string
  /** `data-testid` of the button. */
  readonly testId?: string | undefined
}

/**
 * Render a dropdown. Opening it focuses the chosen option; arrows move, Enter chooses, Escape closes only the list.
 * @param props - Value, options, and change callback.
 * @returns The dropdown button and, while open, its list.
 */
export function Select<Value extends string>({
  value, options, onChange, placeholder, disabled = false, 'aria-label': label, className, testId,
}: SelectProps<Value>) {
  const field = useField()
  const valueId = useId()
  const [open, setOpen] = useState(false)
  const chosenRow = useRef<HTMLSpanElement>(null)
  const chosen = options.find(option => option.value === value)
  const close = useCallback((): void => { setOpen(false) }, [])

  useEffect(() => {
    const row = open ? chosenRow.current?.closest('button') : null
    if (row) focusWithoutRing(row)
  }, [open])

  const toggle = useCallback((): void => { setOpen(current => !current) }, [])

  const openWithArrow = useCallback((event: KeyboardEvent<HTMLButtonElement>): void => {
    if (open || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    setOpen(true)
  }, [open])

  const choose = useCallback((id: string): void => {
    setOpen(false)
    const next = options.find(option => option.value === id)
    if (next && next.value !== value) onChange(next.value)
  }, [onChange, options, value])

  return (
    <Menu
      anchor={(
        <button
          aria-describedby={field?.describedBy}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-invalid={field?.invalid || undefined}
          aria-label={field ? undefined : [label, chosen?.label].filter(Boolean).join(' ')}
          aria-labelledby={field ? `${field.labelId} ${valueId}` : undefined}
          className={joinClasses(css.control, css.select)}
          data-testid={testId}
          data-value={value}
          disabled={disabled}
          id={field?.controlId}
          onClick={toggle}
          onKeyDown={openWithArrow}
          type="button"
        >
          <span className={joinClasses(css.selectValue, chosen ? undefined : css.placeholder)} id={valueId}>
            {chosen?.label ?? placeholder}
          </span>
          <IconChevronDownOutlineRegular aria-hidden="true" className={css.chevron} size={16} />
        </button>
      )}
      autoFocus
      className={joinClasses(css.selectRoot, className)}
      items={options.map(option => ({
        id: option.value,
        label: <span ref={option.value === value ? chosenRow : undefined}>{option.label}</span>,
        ...(option.disabled === undefined ? {} : { disabled: option.disabled }),
      }))}
      maxVisibleRows={8}
      minWidthFromAnchor
      onClose={close}
      onSelect={choose}
      open={open && !disabled}
      portal
      selectedId={value}
    />
  )
}

/** One card of {@link RadioCards}. */
export interface RadioCardOption<Value extends string> extends ChoiceOption<Value> {
  /** Sentence explaining the choice. */
  readonly description?: string
  /** Leading icon. */
  readonly icon?: ReactNode
}

/** Props for {@link RadioCards}. */
export interface RadioCardsProps<Value extends string> {
  readonly value: Value
  readonly options: readonly RadioCardOption<Value>[]
  readonly onChange: (value: Value) => void
  /** `row` for a few short choices side by side, `stack` for choices with descriptions. */
  readonly layout?: 'row' | 'stack'
  readonly disabled?: boolean
  /** Accessible name when the group is not inside a `Field`. */
  readonly 'aria-label'?: string
}

/**
 * Render choices as cards that are all visible. Tab stops once at the group; arrows move and choose.
 * @param props - Value, options, and change callback.
 * @returns The radio group.
 */
export function RadioCards<Value extends string>({
  value, options, onChange, layout = 'stack', disabled = false, 'aria-label': label,
}: RadioCardsProps<Value>) {
  const field = useField()
  const enabled = options.filter(option => !option.disabled)
  // Without a chosen card, the first enabled one is the Tab stop.
  const stop = enabled.some(option => option.value === value) ? value : enabled[0]?.value

  const move = (event: KeyboardEvent<HTMLButtonElement>, from: Value): void => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0
    if (step === 0) return
    event.preventDefault()
    const index = enabled.findIndex(option => option.value === from)
    const next = enabled[(index + step + enabled.length) % enabled.length]
    if (!next) return
    const cards = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')
    cards?.[options.indexOf(next)]?.focus()
    if (next.value !== value) onChange(next.value)
  }

  return (
    <div
      aria-describedby={field?.describedBy}
      aria-invalid={field?.invalid || undefined}
      aria-label={field ? undefined : label}
      aria-labelledby={field?.labelId}
      className={joinClasses(css.cards, layout === 'row' ? css.cardsRow : undefined)}
      role="radiogroup"
    >
      {options.map(option => (
        <button
          aria-checked={option.value === value}
          className={css.card}
          disabled={disabled || option.disabled}
          key={option.value}
          onClick={() => { if (option.value !== value) onChange(option.value) }}
          onKeyDown={event => { move(event, option.value) }}
          role="radio"
          tabIndex={option.value === stop ? 0 : -1}
          type="button"
        >
          {option.icon}
          <span className={css.cardText}>
            <span className={css.cardLabel}>{option.label}</span>
            {option.description ? <span className={css.hint}>{option.description}</span> : null}
          </span>
          {layout === 'stack' && option.value === value ? <IconCheckOutlineRegular aria-hidden="true" size={16} /> : null}
        </button>
      ))}
    </div>
  )
}

/**
 * Choose one of a short list of visible options with native radio keyboard navigation.
 * @param props - Label, choices and controlled selection.
 * @returns An inline group of mutually exclusive options.
 */
export function SegmentedControl<Value extends string>({
  value, options, onChange, disabled, 'aria-label': label,
}: Pick<SelectProps<Value>, 'value' | 'options' | 'onChange' | 'disabled' | 'aria-label'>) {
  const name = useId()
  return <div role="radiogroup" aria-label={label} className={css.segments}>
    {options.map(option => <label key={option.value}>
      <input type="radio" name={name} value={option.value} checked={value === option.value}
        disabled={disabled || option.disabled} onChange={() => { onChange(option.value) }} />
      <span>{option.label}</span>
    </label>)}
  </div>
}
