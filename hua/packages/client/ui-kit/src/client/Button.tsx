/** 32px action button with a progress state. */
import type { ComponentProps } from 'react'
import { Button as BaseButton, IconCloseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './kit.module.css'

/**
 * @param props - Localized name and icon. The containing toolbar may hide the text span.
 * @returns A toolbar button that retains its name and tooltip in icon-only mode.
 */
export function ToolbarButton({ label, children, className, title = label, ...props }: ComponentProps<'button'> & { label: string }) {
  return <button type="button" {...props} className={joinClasses(css.tool, className)} title={title} aria-label={label}>
    {children}<span>{label}</span>
  </button>
}

/**
 * @param props - Localized name and native button attributes.
 * @returns A close control for panel headers and dialogs.
 */
export function CloseButton({ label, className, ...props }: ComponentProps<'button'> & { label: string }) {
  return <button type="button" {...props} className={joinClasses(css.panelClose, className)} title={label} aria-label={label}>
    <IconCloseOutlineRegular aria-hidden="true" size={16} />
  </button>
}

/** Props for {@link Button}. */
export interface ButtonProps extends ComponentProps<'button'> {
  /** Visual family; `primary` marks the one main action, `danger` a destructive one. */
  readonly variant?: 'primary' | 'outline' | 'ghost' | 'danger'
  /** Shows a spinner and blocks activation while the action is running. */
  readonly busy?: boolean
}

/**
 * Render an action button.
 * @param props - Visual family, progress state, and native button attributes; `type` defaults to `button`.
 * @returns The button element.
 */
export function Button({ variant = 'outline', busy = false, disabled, className, children, ...rest }: ButtonProps) {
  return (
    <BaseButton
      {...rest}
      aria-busy={busy || undefined}
      className={joinClasses(css.button, css[`button-${variant}`], className)}
      disabled={busy || disabled}
      variant={variant === 'danger' ? 'ghost' : variant}
    >
      {busy ? <span aria-hidden="true" className={css.spinner} /> : null}
      {children}
    </BaseButton>
  )
}

/**
 * Join the class names that are present.
 * @param names - Class names, some possibly absent.
 * @returns Space-separated class attribute value.
 */
export function joinClasses(...names: readonly (string | undefined)[]): string {
  return names.filter(Boolean).join(' ')
}
