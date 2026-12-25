/** Labeled form field and the text controls that read its label, hint, and error. */
import { createContext, useContext, useId, useMemo, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { IconEyeOffOutlineRegular, IconEyeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { joinClasses } from './Button.tsx'
import type { KitTranslate } from './copy.ts'
import css from './kit.module.css'

interface FieldState {
  readonly controlId: string
  readonly labelId: string
  readonly describedBy: string | undefined
  readonly invalid: boolean
}

const FieldContext = createContext<FieldState | null>(null)

/**
 * Read the enclosing {@link Field}, for controls that are not a native input.
 * @returns The field's ids and validity, or `null` outside a field.
 */
export function useField(): FieldState | null {
  return useContext(FieldContext)
}

/** Attributes that connect a native control to its field. */
function useNativeFieldProps(): { id?: string; 'aria-describedby'?: string | undefined; 'aria-invalid'?: true | undefined } {
  const field = useField()
  if (!field) return {}
  return { id: field.controlId, 'aria-describedby': field.describedBy, 'aria-invalid': field.invalid || undefined }
}

/** Props for {@link Field}. */
export interface FieldProps {
  /** Field name. */
  readonly label: string
  /** Short help under the control. */
  readonly hint?: string | undefined
  /** Problem shown under the control; marks the control invalid. */
  readonly error?: string | undefined
  /** Button that resolves the error, shown with it. */
  readonly errorAction?: ReactNode
  /** Exactly one kit control, optionally followed by content that belongs to it. */
  readonly children: ReactNode
}

/**
 * Lay out one control with its label, hint, and error.
 * @param props - Copy and the control.
 * @returns The field.
 */
export function Field({ label, hint, error, errorAction, children }: FieldProps) {
  const id = useId()
  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined
  const invalid = Boolean(error)
  const state = useMemo(
    () => ({ controlId: `${id}-control`, labelId: `${id}-label`, describedBy, invalid }),
    [describedBy, id, invalid],
  )
  return (
    <div className={css.field}>
      <label className={css.label} htmlFor={state.controlId} id={state.labelId}>{label}</label>
      <FieldContext value={state}>{children}</FieldContext>
      {hint ? <p className={css.hint} id={`${id}-hint`}>{hint}</p> : null}
      {error ? <p className={css.error} id={`${id}-error`} role="alert">{error}</p> : null}
      {error && errorAction ? <div>{errorAction}</div> : null}
    </div>
  )
}

/**
 * Render a single-line text input.
 * @param props - Native input attributes.
 * @returns The input.
 */
export function TextInput({ className, ...props }: ComponentProps<'input'>) {
  return <input type="text" {...useNativeFieldProps()} {...props} className={joinClasses(css.control, className)} />
}

/**
 * Render a multi-line text input. Its height stays fixed and long text scrolls, so it cannot stretch a dialog.
 * @param props - Native textarea attributes; `rows` defaults to 4.
 * @returns The textarea.
 */
export function TextArea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea rows={4} {...useNativeFieldProps()} {...props} className={joinClasses(css.control, css.textarea, className)} />
}

/** Props for {@link SecretInput}. */
export interface SecretInputProps extends Omit<ComponentProps<'input'>, 'type'> {
  /** Translator covering the kit entries. */
  readonly t: KitTranslate
}

/**
 * Render a key or password input whose value stays hidden until the person asks to see it.
 * @param props - Native input attributes and the translator.
 * @returns The input with its visibility button.
 */
export function SecretInput({ t, className, disabled, ...props }: SecretInputProps) {
  const [visible, setVisible] = useState(false)
  return (
    <span className={css.secret}>
      <TextInput
        autoCapitalize="none"
        autoComplete="new-password"
        spellCheck={false}
        {...props}
        className={joinClasses(css.secretInput, className)}
        disabled={disabled}
        type={visible ? 'text' : 'password'}
      />
      <button
        aria-label={t(visible ? 'kitHideSecret' : 'kitShowSecret')}
        aria-pressed={visible}
        className={css.secretToggle}
        disabled={disabled}
        onClick={() => { setVisible(!visible) }}
        type="button"
      >
        {visible ? <IconEyeOffOutlineRegular aria-hidden="true" size={16} /> : <IconEyeOutlineRegular aria-hidden="true" size={16} />}
      </button>
    </span>
  )
}
