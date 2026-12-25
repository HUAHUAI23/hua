/** 32px action button with a progress state. */
import type { ComponentProps } from 'react'
import { Button as BaseButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './kit.module.css'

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
